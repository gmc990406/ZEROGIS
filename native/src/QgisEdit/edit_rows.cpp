#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMap>
#include <QDir>
#include <QElapsedTimer>
#include <QFileInfo>
#include <QLibrary>
#include <QRegularExpression>
#include <qgsapplication.h>
#include <qgsfield.h>
#include <qgsmemoryproviderutils.h>
#include <qgsproviderregistry.h>
#include <qgstransaction.h>
#include <qgsvariantutils.h>
#include <qgsvectordataprovider.h>
#include <qgsvectorlayer.h>
#include <qgsvectorlayerutils.h>

#include <iostream>
#include <memory>
#include <stdexcept>
#include <vector>

namespace
{
void require(bool condition, const char *code)
{
    if (!condition)
        throw std::runtime_error(code);
}

QgsGeometry geometry(const QJsonObject &row, const QString &key)
{
    QgsGeometry value;
    const auto hex = row.value(key).toString().toLatin1();
    if (!hex.isEmpty())
    {
        const auto bytes = QByteArray::fromHex(hex);
        require(bytes.toHex() == hex.toLower(), "INVALID_GEOMETRY");
        value.fromWkb(bytes);
        require(!value.isNull(), "INVALID_GEOMETRY");
    }
    return value;
}

QVariant editValue(const QJsonValue &value, QVariant::Type type)
{
    if (value.isNull())
        return QVariant(type);
    auto converted = value.toVariant();
    require(converted.convert(type), "VALIDATION_FAILED");
    return converted;
}

QJsonObject applyRows(const QJsonArray &rows)
{
    require(!rows.isEmpty(), "EDIT_PROTOCOL");
    auto geometryType = Qgis::WkbType::NoGeometry;
    QMap<QString, QVariant::Type> types;
    for (const auto &entry : rows)
    {
        const auto item = entry.toObject();
        for (const auto &name : {QStringLiteral("before"), QStringLiteral("values")})
        {
            const auto values = item.value(name).toObject();
            for (auto it = values.begin(); it != values.end(); ++it)
            {
                if (it.value().isNull())
                {
                    if (!types.contains(it.key()))
                        types.insert(it.key(), QVariant::Invalid);
                }
                else
                    types[it.key()] = it.value().toVariant().type();
            }
        }
        if (geometryType == Qgis::WkbType::NoGeometry && item.contains("wkbHex"))
            geometryType = geometry(item, QStringLiteral("wkbHex")).wkbType();
    }
    QgsFields fields;
    for (auto type = types.begin(); type != types.end(); ++type)
    {
        if (type.value() == QVariant::Invalid)
            type.value() = QVariant::String;
        fields.append(QgsField(type.key(), type.value()));
    }
    std::unique_ptr<QgsVectorLayer> layer(
        QgsMemoryProviderUtils::createMemoryLayer(QStringLiteral("edit"), fields, geometryType));
    require(layer && layer->isValid() && layer->startEditing(), "QGIS_EDIT_UNAVAILABLE");
    layer->beginEditCommand(QStringLiteral("edit"));
    QJsonArray output;
    for (const auto &entry : rows)
    {
        const auto item = entry.toObject();
        const auto kind = item.value("kind").toString();
        const auto changes = item.value("values").toObject();
        QgsFeature row(fields);
        QJsonObject result{{"fid", item.value("fid")}};
        if (kind == QStringLiteral("create"))
        {
            for (auto it = changes.begin(); it != changes.end(); ++it)
                require(row.setAttribute(it.key(), editValue(it.value(), types.value(it.key()))), "FIELD_MISSING");
            if (item.contains("wkbHex"))
                row.setGeometry(geometry(item, QStringLiteral("wkbHex")));
            require(layer->addFeature(row), "VALIDATION_FAILED");
        }
        else
        {
            const auto previous = item.value("before").toObject();
            for (auto it = previous.begin(); it != previous.end(); ++it)
                require(row.setAttribute(it.key(), editValue(it.value(), types.value(it.key()))), "FIELD_MISSING");
            if (item.contains("beforeWkb"))
                row.setGeometry(geometry(item, QStringLiteral("beforeWkb")));
            QgsFeatureList seed{row};
            require(layer->dataProvider()->addFeatures(seed) && seed.size() == 1, "QGIS_EDIT_UNAVAILABLE");
            const auto id = seed.front().id();
            if (kind == QStringLiteral("delete"))
            {
                require(layer->deleteFeature(id) && !layer->getFeature(id).isValid(), "VALIDATION_FAILED");
                result.insert("deleted", true);
                output.append(result);
                continue;
            }
            require(kind == QStringLiteral("update"), "EDIT_PROTOCOL");
            QgsAttributeMap values;
            for (auto it = changes.begin(); it != changes.end(); ++it)
                values.insert(fields.indexFromName(it.key()), editValue(it.value(), types.value(it.key())));
            if (!values.isEmpty())
                require(layer->changeAttributeValues(id, values, {}, true), "VALIDATION_FAILED");
            if (item.contains("wkbHex"))
            {
                auto proposed = geometry(item, QStringLiteral("wkbHex"));
                require(!proposed.isNull() && proposed.isGeosValid() &&
                        layer->changeGeometry(id, proposed, true), "INVALID_GEOMETRY");
            }
            row.setId(id);
        }
        const auto effective = layer->getFeature(row.id());
        require(effective.isValid(), "QGIS_EDIT_READBACK");
        QJsonObject values;
        for (auto it = changes.begin(); it != changes.end(); ++it)
        {
            const auto observed = effective.attribute(it.key());
            const auto wire = observed.isNull() ? QJsonValue(QJsonValue::Null) : QJsonValue::fromVariant(observed);
            require(wire == it.value(), "QGIS_EDIT_READBACK");
            values.insert(it.key(), wire);
        }
        result.insert("values", values);
        if (item.contains("wkbHex"))
        {
            const auto edited = effective.geometry();
            require(!edited.isNull() && !edited.isEmpty() && edited.isGeosValid(), "INVALID_GEOMETRY");
            result.insert("wkbHex", QString::fromLatin1(edited.asWkb().toHex()));
        }
        output.append(result);
    }
    layer->endEditCommand();
    return {{"rows", output}};
}

std::unique_ptr<QgsVectorLayer> fileLayer(const QString &path, const QString &name)
{
    const auto uri = QgsProviderRegistry::instance()->encodeUri(
        "ogr", {{"path", QDir::fromNativeSeparators(path)}, {"layerName", name}});
    QgsVectorLayer::LayerOptions options(false);
    options.skipCrsValidation = true;
    auto layer = std::make_unique<QgsVectorLayer>(QString(), name, QString(), options);
    layer->setDataSource(uri, name, "ogr", QgsDataProvider::ProviderOptions(),
                         Qgis::DataProviderReadFlag::SkipFeatureCount);
    require(layer->isValid() && layer->supportsEditing(), "QGIS_FILE_EDIT_UNAVAILABLE");
    return layer;
}

std::unique_ptr<QgsVectorLayer> openFileGdbLayer(const QString &path, const QString &name)
{
    require(QFileInfo(path).isDir() && path.endsWith(".gdb", Qt::CaseInsensitive) &&
            !name.isEmpty(), "INVALID_SOURCE");
    auto layer = fileLayer(path, name);
    require(layer->startEditing(), "QGIS_FILE_EDIT_UNAVAILABLE");
    return layer;
}

QVariant fieldValue(const QJsonValue &value, const QgsField &field)
{
    if (value.isNull())
        return QgsVariantUtils::createNullVariant(field.type());
    auto parsed = value.toVariant();
    if (value.isString() && (field.type() == QVariant::Date || field.type() == QVariant::DateTime))
    {
        auto iso = value.toString();
        iso.replace('/', '-');
        if (iso.size() > 10 && iso.at(10) == ' ')
            iso[10] = 'T';
        parsed = iso;
    }
    require(field.convertCompatible(parsed), "VALIDATION_FAILED");
    return parsed;
}

QString sqlText(QString value)
{
    return QStringLiteral("'") + value.replace('\'', QStringLiteral("''")) + QStringLiteral("'");
}

void verifyGeoPackageRow(QgsVectorLayer &layer, QgsFeatureId id, const QJsonObject &row,
                         int rowIndex, QJsonArray &geometryDifferences)
{
    const auto saved = layer.getFeature(id);
    require(saved.isValid(), "READBACK_FAILED");
    const auto expected = row.value("expectedValues").toObject();
    const auto fields = layer.fields();
    for (auto it = expected.constBegin(); it != expected.constEnd(); ++it)
    {
        const int index = fields.indexFromName(it.key());
        require(index >= 0, "FIELD_MISSING");
        const auto actual = saved.attribute(index);
        if (it.value().isNull())
            require(QgsVariantUtils::isNull(actual), "READBACK_FAILED");
        else
            require(!QgsVariantUtils::isNull(actual) && actual == fieldValue(it.value(), fields.at(index)),
                    "READBACK_FAILED");
    }
    const auto expectedShape = geometry(row, row.contains("wkbHex") ? "wkbHex" : "expectedWkbHex");
    const auto actualWkb = saved.geometry().asWkb();
    if (actualWkb != expectedShape.asWkb())
        geometryDifferences.append(QJsonObject{{"index", rowIndex},
            {"wkbHex", QString::fromLatin1(actualWkb.toHex())}});
}

struct FileEdit
{
    using RegisterIndexDriver = int (*)();
    using BeginIndexBatch = int (*)(const char *);
    using FinishIndexBatch = int (*)(int *);
    using ReadSpatialTimings = void (*)(double *);

    std::unique_ptr<QgsVectorLayer> layer;
    std::unique_ptr<QgsTransaction> geoPackageTransaction;
    QJsonObject geoPackageIds;
    QString geoPackageCommitId;
    QString geoPackageFieldTable;
    bool fieldDefinitionVerified = false;
    QStringList inserted;
    QString sourcePath;
    const QString indexPlugin = qEnvironmentVariable("GW_QGIS_FILEGDB_INDEX_PLUGIN");
    QLibrary indexDriver;
    BeginIndexBatch beginIndexBatch = nullptr;
    FinishIndexBatch finishIndexBatch = nullptr;
    ReadSpatialTimings readSpatialTimings = nullptr;

    FileEdit()
    {
        if (indexPlugin.isEmpty())
            return;
        indexDriver.setFileName(indexPlugin);
        indexDriver.setLoadHints(QLibrary::PreventUnloadHint);
        const auto registerDriver = reinterpret_cast<RegisterIndexDriver>(
            indexDriver.resolve("GWRegisterOpenFileGDB"));
        const auto begin = reinterpret_cast<BeginIndexBatch>(
            indexDriver.resolve("GWBeginOpenFileGDBIndexBatch"));
        const auto finish = reinterpret_cast<FinishIndexBatch>(
            indexDriver.resolve("GWFinishOpenFileGDBIndexBatch"));
        if (registerDriver && begin && finish && registerDriver() == 1)
        {
            beginIndexBatch = begin;
            finishIndexBatch = finish;
            readSpatialTimings = reinterpret_cast<ReadSpatialTimings>(
                indexDriver.resolve("GWGetOpenFileGDBSpatialTimings"));
        }
    }

    bool indexDriverReady() const
    {
        return indexPlugin.isEmpty() || beginIndexBatch;
    }

    void reset()
    {
        if (geoPackageTransaction)
        {
            QString error;
            geoPackageTransaction->rollback(error);
            geoPackageTransaction.reset();
        }
        layer.reset();
        inserted.clear();
        geoPackageIds = {};
        geoPackageCommitId.clear();
        geoPackageFieldTable.clear();
        fieldDefinitionVerified = false;
        fieldChange = {};
    }

    QJsonObject fieldChange;

    static QVariant::Type schemaFieldType(const QString &name)
    {
        static const QMap<QString, QVariant::Type> types{{"String", QVariant::String}, {"Integer", QVariant::Int},
            {"Integer64", QVariant::LongLong}, {"Real", QVariant::Double}, {"Date", QVariant::Date},
            {"DateTime", QVariant::DateTime}};
        return types.value(name, QVariant::Invalid);
    }

    static QString sqlIdentifier(QString name)
    {
        return QStringLiteral("\"") + name.replace(QStringLiteral("\""), QStringLiteral("\"\"")) + QStringLiteral("\"");
    }

    void addConstrainedGeoPackageField(const QJsonObject &request)
    {
        require(bool(geoPackageTransaction) && !geoPackageFieldTable.isEmpty(), "FIELD_DDL_UNSUPPORTED");
        const auto field = request.value("name").toString();
        const auto kind = request.value("type").toString();
        static const QMap<QString, QString> declarations{{"String","TEXT"}, {"Integer","MEDIUMINT"},
            {"Integer64","INTEGER"}, {"Real","REAL"}, {"Date","DATE"}, {"DateTime","DATETIME"}};
        auto type = declarations.value(kind);
        require(!type.isEmpty() && !field.isEmpty(), "FIELD_TYPE_INVALID");
        if (kind == "String" && request.contains("width"))
            type += "(" + QString::number(request.value("width").toInt()) + ")";
        const bool required = request.contains("nullable") && !request.value("nullable").toBool();
        const bool hasDefault = request.contains("defaultValue");
        auto defaultSql = request.value("defaultValue").toString();
        if (hasDefault)
        {
            if (kind == "String")
                defaultSql = sqlText(defaultSql);
            else
            {
                static const QRegularExpression number(QStringLiteral("^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"));
                require(number.match(defaultSql).hasMatch(), "FIELD_DEFAULT_INVALID");
            }
        }
        const QString alter = "ALTER TABLE " + sqlIdentifier(geoPackageFieldTable) +
            " ADD COLUMN " + sqlIdentifier(field) + " " + type +
            (required ? " NOT NULL" : "") + (hasDefault ? " DEFAULT " + defaultSql : QString());
        QString error;
        require(geoPackageTransaction->executeSql(alter,error), "FIELD_WRITE_FAILED");
        // Test the physical column on the same QGIS transaction connection before committing.
        const QString expected = "name=" + sqlText(field) + " AND upper(type)=" + sqlText(type.toUpper()) +
            " AND \"notnull\"=" + QString::number(int(required)) +
            (hasDefault ? " AND dflt_value=" + sqlText(defaultSql) : " AND dflt_value IS NULL");
        require(geoPackageTransaction->executeSql("CREATE TEMP TABLE zg_field_verify(ok INTEGER CHECK(ok=1))",error) &&
                geoPackageTransaction->executeSql("INSERT INTO temp.zg_field_verify SELECT EXISTS(SELECT 1 FROM pragma_table_info(" +
                    sqlText(geoPackageFieldTable) + ") WHERE " + expected + ")",error) &&
                geoPackageTransaction->executeSql("DROP TABLE temp.zg_field_verify",error), "FIELD_READBACK_FAILED");
        fieldDefinitionVerified = true;
    }

    void editField(const QJsonObject &request)
    {
        const auto action = request.value("action").toString();
        const auto name = request.value("name").toString();
        const auto field = request.value("field").toString();
        const auto fields = layer->fields();
        const int index = fields.indexFromName(field);
        if (action == "add")
        {
            const auto type = schemaFieldType(request.value("type").toString());
            require(type != QVariant::Invalid && !name.isEmpty() && fields.indexFromName(name) < 0,
                    "FIELD_TYPE_INVALID");
            if (request.contains("nullable") || request.contains("defaultValue"))
                addConstrainedGeoPackageField(request);
            else
                require(layer->addAttribute(QgsField(name, type, QString(), request.value("width").toInt())), "FIELD_WRITE_FAILED");
        }
        else if (action == "rename")
            require(index >= 0 && !name.isEmpty() && fields.indexFromName(name) < 0 &&
                    layer->renameAttribute(index, name), "FIELD_WRITE_FAILED");
        else
            require(action == "delete" && index >= 0 && layer->deleteAttribute(index), "FIELD_WRITE_FAILED");
        fieldChange = request;
    }

    bool fieldPersisted() const
    {
        if (fieldChange.isEmpty() || fieldDefinitionVerified) return true;
        const auto fields = layer->dataProvider()->fields();
        const auto oldName = fieldChange.value("field").toString();
        const auto name = fieldChange.value("name").toString();
        if (!oldName.isEmpty() && fields.indexFromName(oldName) >= 0) return false;
        if (name.isEmpty()) return true;
        const int index = fields.indexFromName(name);
        if (index < 0) return false;
        return fieldChange.value("action").toString() != "add" ||
               (fields.at(index).type() == schemaFieldType(fieldChange.value("type").toString()) &&
                (!fieldChange.contains("width") || fields.at(index).length() == fieldChange.value("width").toInt()));
    }

    void beginGeoPackage(const QJsonObject &request)
    {
        reset();
        const auto path = request.value("path").toString();
        const auto name = request.value("layer").toString();
        const auto commitId = request.value("commitId").toString();
        const auto planHash = request.value("planHash").toString();
        static const QRegularExpression idPattern(QStringLiteral("^[a-f0-9]{32}$"));
        static const QRegularExpression hashPattern(QStringLiteral("^[a-f0-9]{64}$"));
        require(QFileInfo(path).isAbsolute() && QFileInfo(path).isFile() && !name.isEmpty(), "INVALID_SOURCE");
        require(idPattern.match(commitId).hasMatch() && hashPattern.match(planHash).hasMatch(), "INVALID_COMMIT");
        layer = fileLayer(path, name);
        require(layer->storageType() == "GPKG" && layer->dataProvider()->enterUpdateMode(),
                "QGIS_FILE_EDIT_UNAVAILABLE");
        geoPackageTransaction.reset(QgsTransaction::create(QSet<QgsVectorLayer *>{layer.get()}));
        QString error;
        require(geoPackageTransaction && geoPackageTransaction->begin(error), "TRANSACTION_UNAVAILABLE");
        require(geoPackageTransaction->executeSql(
                    "CREATE TABLE IF NOT EXISTS zgw_edit_receipts(id TEXT PRIMARY KEY,plan TEXT NOT NULL,result TEXT NOT NULL)", error),
                "SOURCE_WRITE_FAILED");
        // Acquire the SQLite writer lock before the core rechecks its committed row baselines.
        require(geoPackageTransaction->executeSql(
                    "INSERT INTO zgw_edit_receipts(id,plan,result) VALUES(" +
                    sqlText(commitId) + "," + sqlText(planHash) + ",'{}')", error), "SOURCE_WRITE_FAILED");
        require(layer->startEditing(), "QGIS_FILE_EDIT_UNAVAILABLE");
        geoPackageCommitId = commitId;
        geoPackageFieldTable = name;
    }

    QJsonObject commitGeoPackage()
    {
        require(bool(geoPackageTransaction) && !geoPackageCommitId.isEmpty(), "EDIT_PROTOCOL");
        const auto result = QJsonObject{{"ok", true}, {"durability", "COMMITTED"},
            {"idMap", geoPackageIds}, {"count", double(layer->featureCount())},
            {"commitId", geoPackageCommitId}, {"commitEngine", "QGIS C++"}};
        QString error;
        if (!layer->commitChanges() || !fieldPersisted() || !geoPackageTransaction->executeSql(
                "UPDATE zgw_edit_receipts SET result=" +
                sqlText(QString::fromUtf8(QJsonDocument(result).toJson(QJsonDocument::Compact))) +
                " WHERE id=" + sqlText(geoPackageCommitId), error))
        {
            reset();
            throw std::runtime_error("QGIS_GPKG_ROLLED_BACK");
        }
        if (!geoPackageTransaction->commit(error))
        {
            const bool rolledBack = geoPackageTransaction->rollback(error);
            reset();
            throw std::runtime_error(rolledBack ? "QGIS_GPKG_ROLLED_BACK" : "COMMIT_UNKNOWN");
        }
        geoPackageTransaction.reset();
        reset();
        return result;
    }

    QJsonObject dispatch(const QString &op, const QJsonObject &request)
    {
        if (op == "file_probe")
        {
            QJsonArray ready;
            std::vector<std::pair<QJsonValue, std::unique_ptr<QgsVectorLayer>>> candidates;
            for (const auto &value : request.value("layers").toArray())
            {
                try
                {
                    auto candidate = openFileGdbLayer(request.value("path").toString(), value.toString());
                    candidates.emplace_back(value, std::move(candidate));
                }
                catch (const std::exception &)
                {
                    // The caller reports capability per layer.
                }
            }
            for (auto &[name, candidate] : candidates)
                if (candidate->rollBack())
                    ready.append(name);
            return {{"layers", ready}};
        }
        if (op == "file_abort")
        {
            reset();
            return {};
        }
        if (op == "file_gpkg_begin")
        {
            try { beginGeoPackage(request); }
            catch (...) { reset(); throw; }
            return {};
        }
        if (op == "file_gpkg_commit")
            return commitGeoPackage();
        if (op == "file_begin")
        {
            require(indexDriverReady(), "QGIS_FILEGDB_INDEX_RUNTIME");
            const auto path = request.value("path").toString();
            const QFileInfo target(path);
            const auto parent = target.dir();
            static const QRegularExpression stage("^\\.zgw-edit-[a-f0-9]{32}$");
            require(parent.dirName() == "new" &&
                    stage.match(QFileInfo(parent.absolutePath()).dir().dirName()).hasMatch(),
                    "STAGE_REQUIRED");
            // The journal submits one layer at a time. Discard a prior private
            // buffer if its caller disappeared before it could send file_abort.
            reset();
            layer = openFileGdbLayer(path, request.value("layer").toString());
            sourcePath = target.absoluteFilePath();
            return {};
        }

        require(bool(layer), "EDIT_PROTOCOL");
        if (op == "file_schema")
        {
            editField(request);
            return {};
        }
        if (op == "file_rows")
        {
            const auto fields = layer->fields();
            const auto rows = request.value("rows").toArray();
            QJsonArray geometryDifferences;
            for (int rowIndex = 0; rowIndex < rows.size(); ++rowIndex)
            {
                const auto row = rows.at(rowIndex).toObject();
                const auto kind = row.value("kind").toString();
                const auto key = row.value("fid").toString();
                if (kind != "create")
                {
                    bool valid = false;
                    const auto id = key.toLongLong(&valid);
                    require(valid && id >= 0, "INVALID_FID");
                    if (kind == "delete")
                    {
                        require(layer->deleteFeature(id), "SOURCE_WRITE_FAILED");
                        if (geoPackageTransaction)
                            require(!layer->getFeature(id).isValid(), "READBACK_FAILED");
                        continue;
                    }
                }
                QgsAttributeMap attributes;
                const auto values = row.value("values").toObject();
                for (auto it = values.begin(); it != values.end(); ++it)
                {
                    const auto index = fields.indexFromName(it.key());
                    require(index >= 0, "FIELD_MISSING");
                    attributes.insert(index, fieldValue(it.value(), fields.at(index)));
                }
                if (kind == "create")
                {
                    auto feature = QgsVectorLayerUtils::createFeature(
                        layer.get(), geometry(row, "wkbHex"), attributes);
                    // Existing drafts distinguish an explicit NULL from an
                    // omitted value. QGIS defaults only apply to omissions.
                    for (auto it = attributes.constBegin(); it != attributes.constEnd(); ++it)
                        feature.setAttribute(it.key(), it.value());
                    require(layer->addFeature(feature), "SOURCE_WRITE_FAILED");
                    if (geoPackageTransaction)
                    {
                        require(feature.id() >= 0, "UNSTABLE_FID");
                        verifyGeoPackageRow(*layer, feature.id(), row, rowIndex, geometryDifferences);
                        geoPackageIds.insert(key, QString::number(feature.id()));
                    }
                    else
                        inserted.append(key);
                }
                else
                {
                    require(kind == "update", "EDIT_PROTOCOL");
                    const auto id = key.toLongLong();
                    if (!attributes.isEmpty())
                        require(layer->changeAttributeValues(id, attributes, {}, true), "SOURCE_WRITE_FAILED");
                    if (row.contains("wkbHex"))
                    {
                        auto shape = geometry(row, "wkbHex");
                        require(layer->changeGeometry(id, shape, true), "SOURCE_WRITE_FAILED");
                    }
                    if (geoPackageTransaction)
                        verifyGeoPackageRow(*layer, id, row, rowIndex, geometryDifferences);
                }
            }
            if (geoPackageTransaction)
                return {{"geometryDifferences", geometryDifferences}};
            return {};
        }

        require(op == "file_commit" && !geoPackageTransaction, "EDIT_PROTOCOL");
        // QGIS 3.44 emits committedFeaturesAdded in insertion order.
        QgsFeatureList written;
        QObject::connect(layer.get(), &QgsVectorLayer::committedFeaturesAdded,
                         layer.get(), [&](const QString &, const QgsFeatureList &features) { written = features; });
        QElapsedTimer timer;
        int spatialRefreshes = 0;
        if (beginIndexBatch)
            require(beginIndexBatch(sourcePath.toUtf8().constData()) == 1, "QGIS_FILEGDB_INDEX_BATCH");
        timer.start();
        bool committed = false;
        try
        {
            committed = layer->commitChanges();
        }
        catch (...)
        {
            layer.reset();
            if (finishIndexBatch)
                finishIndexBatch(&spatialRefreshes);
            throw;
        }
        const double commitMs = timer.nsecsElapsed() / 1000000.0;
        timer.restart();
        layer.reset();
        const bool indexesComplete = !finishIndexBatch || finishIndexBatch(&spatialRefreshes) == 1;
        const double closeMs = timer.nsecsElapsed() / 1000000.0;
        require(committed && written.size() == inserted.size(), "QGIS_FILE_COMMIT_FAILED");
        require(indexesComplete, "QGIS_FILEGDB_INDEX_SYNC_FAILED");
        QJsonObject ids;
        for (int i = 0; i < written.size(); ++i)
        {
            require(written[i].id() >= 0, "UNSTABLE_FID");
            ids.insert(inserted[i], QString::number(written[i].id()));
        }
        inserted.clear();
        QJsonObject result{{"idMap", ids}, {"commitMs", commitMs}, {"closeMs", closeMs}};
        if (finishIndexBatch)
            result.insert("spatialIndexRefreshes", spatialRefreshes);
        if (spatialRefreshes && readSpatialTimings)
        {
            double metrics[5] = {};
            readSpatialTimings(metrics);
            result.insert("spatialIndexTiming", QJsonObject{
                {"gridScanMs", metrics[0]}, {"keyScanMs", metrics[1]},
                {"indexWriteMs", metrics[2]}, {"singlePass", metrics[3]},
                {"gridChanged", metrics[4]}});
        }
        return result;
    }
};
}

int main(int argc, char **argv)
{
    const auto prefix = qEnvironmentVariable("QGIS_PREFIX_PATH");
    if (prefix.isEmpty())
        return 2;
    QgsApplication application(argc, argv, false);
    QgsApplication::setPrefixPath(prefix, true);
    QgsApplication::initQgis();
    FileEdit fileEdit;
    std::string line;
    while (std::getline(std::cin, line))
    {
        const auto request = QJsonDocument::fromJson(QByteArray::fromStdString(line)).object();
        QJsonObject reply{{"version", 1}, {"id", request.value("id")}};
        try
        {
            require(request.value("version").toInt() == 1 && request.value("id").isString(), "EDIT_PROTOCOL");
            const auto operation = request.value("operation").toString();
            if (operation == QStringLiteral("health"))
                reply.insert("result", QJsonObject{{"engine", "QGIS C++"}, {"version", Qgis::version()},
                    {"ogr", fileEdit.indexDriverReady() &&
                            QgsProviderRegistry::instance()->providerList().contains("ogr")},
                    {"fileGdbIndexBatch", bool(fileEdit.beginIndexBatch)}});
            else if (operation.startsWith("file_"))
                reply.insert("result", fileEdit.dispatch(operation, request));
            else
            {
                require(operation == QStringLiteral("apply"), "EDIT_PROTOCOL");
                reply.insert("result", applyRows(request.value("rows").toArray()));
            }
            reply.insert("ok", true);
        }
        catch (const std::exception &error)
        {
            reply.insert("ok", false);
            reply.insert("code", QString::fromLatin1(error.what()));
        }
        std::cout << QJsonDocument(reply).toJson(QJsonDocument::Compact).constData() << std::endl;
    }
    fileEdit.reset();
    QgsApplication::exitQgis();
    return 0;
}
