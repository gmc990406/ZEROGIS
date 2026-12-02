#include <windows.h>

#include <cpl_conv.h>
#include <cpl_json.h>
#include <ogrsf_frmts.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

namespace fs = std::filesystem;

// OpenFileGDB v3 assigns each OBJECTID to a logical slot in the row index.
// A stale nonzero index entry can still point at a deleted (negative-length) row.
class ReadOnlyFile {
    HANDLE file = INVALID_HANDLE_VALUE;

public:
    const unsigned char* bytes = nullptr;
    uint64_t size = 0;

    ~ReadOnlyFile() {
        if (bytes) UnmapViewOfFile(bytes);
        if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    }

    bool open(const fs::path& path) {
        file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        LARGE_INTEGER length{};
        if (file == INVALID_HANDLE_VALUE || !GetFileSizeEx(file, &length) || length.QuadPart <= 0)
            return false;
        size = static_cast<uint64_t>(length.QuadPart);
        const HANDLE mapping = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
        if (!mapping) return false;
        bytes = static_cast<const unsigned char*>(MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0));
        CloseHandle(mapping);
        return bytes != nullptr;
    }

    ReadOnlyFile() = default;
    ReadOnlyFile(const ReadOnlyFile&) = delete;
    ReadOnlyFile& operator=(const ReadOnlyFile&) = delete;
};

static uint64_t littleEndian(const unsigned char* bytes, unsigned width) {
    uint64_t value = 0;
    for (unsigned i = 0; i < width; ++i)
        value |= static_cast<uint64_t>(bytes[i]) << (8 * i);
    return value;
}

static void checkIndex(bool valid) {
    if (!valid) throw std::runtime_error("FileGDB row index cannot be verified");
}

static CPLJSONObject scanFileGdbFids(const fs::path& path, const std::string& name,
                                    const std::function<void(GIntBig)>& visit) {
    CPLJSONObject result;
    result.Add("supported", false);
    const char* drivers[] = {"OpenFileGDB", nullptr};
    const char* options[] = {"LIST_ALL_TABLES=YES", nullptr};
    std::unique_ptr<GDALDataset, decltype(&GDALClose)> dataset(
        static_cast<GDALDataset*>(GDALOpenEx(path.u8string().c_str(),
            GDAL_OF_VECTOR | GDAL_OF_READONLY, drivers, options, nullptr)), GDALClose);
    if (!dataset) return result;
    auto* catalog = dataset->GetLayerByName("GDB_SystemCatalog");
    auto* layer = dataset->GetLayerByName(name.c_str());
    if (!catalog || !layer || !*layer->GetFIDColumn()) return result;
    const int nameIndex = catalog->GetLayerDefn()->GetFieldIndex("Name");
    if (nameIndex < 0) return result;
    GIntBig tableId = 0;
    while (auto* raw = catalog->GetNextFeature()) {
        std::unique_ptr<OGRFeature, decltype(&OGRFeature::DestroyFeature)> row(raw, OGRFeature::DestroyFeature);
        if (std::string(row->GetFieldAsString(nameIndex)) == layer->GetName()) {
            checkIndex(tableId == 0);
            tableId = row->GetFID();
        }
    }
    if (tableId <= 0 || tableId > 0xffffffffLL) return result;
    char prefix[12]{};
    std::snprintf(prefix, sizeof(prefix), "a%08x", static_cast<unsigned>(tableId));
    const auto indexPath = path / (std::string(prefix) + ".gdbtablx");
    if (!fs::is_regular_file(indexPath)) return result;
    ReadOnlyFile index;
    checkIndex(index.open(indexPath) && index.size >= 16);
    if (littleEndian(index.bytes, 4) != 3) return result;

    const auto blocks = littleEndian(index.bytes + 4, 4);
    const auto slots = littleEndian(index.bytes + 8, 4);
    const auto width = static_cast<unsigned>(littleEndian(index.bytes + 12, 4));
    const auto expected = layer->GetFeatureCount(FALSE);
    checkIndex(width >= 4 && width <= 6 && slots <= 0x7fffffff && expected >= 0);
    if (!blocks) {
        checkIndex(!slots && expected == 0);
        result.Set("supported", true);
        result.Add("deletedSlots", 0);
        return result;
    }

    constexpr uint64_t blockSize = 1024;
    const auto trailer = 16 + blocks * width * blockSize;
    checkIndex(trailer + 16 <= index.size);
    const auto* layout = index.bytes + trailer;
    const auto hasBitmap = littleEndian(layout, 4) != 0;
    const auto logicalBlocks = littleEndian(layout + 4, 4);
    checkIndex(littleEndian(layout + 8, 4) == blocks && logicalBlocks <= 0x200000 &&
               slots <= logicalBlocks * blockSize && (!hasBitmap ? logicalBlocks == blocks :
                   (logicalBlocks + 7) / 8 <= index.size - trailer - 16));
    const auto* bitmap = layout + 16;
    ReadOnlyFile table;
    checkIndex(table.open(path / (std::string(prefix) + ".gdbtable")) && table.size >= 40 &&
               littleEndian(table.bytes, 4) == 3);

    uint64_t physicalBlock = 0, deleted = 0, live = 0;
    for (uint64_t block = 0; block < logicalBlocks; ++block) {
        if (hasBitmap && !(bitmap[block / 8] & (1u << (block % 8)))) continue;
        checkIndex(physicalBlock < blocks);
        for (uint64_t i = 0; i < blockSize && block * blockSize + i < slots; ++i) {
            const auto offset = littleEndian(index.bytes + 16 + (physicalBlock * blockSize + i) * width, width);
            if (!offset) continue;
            checkIndex(offset >= 40 && offset <= table.size - 4);
            const auto rawLength = littleEndian(table.bytes + offset, 4);
            if (rawLength >= 0x80000000) {
                const auto deletedLength = 0x100000000ULL - rawLength;
                checkIndex(deletedLength <= table.size - offset - 4);
                ++deleted;
            } else {
                checkIndex(rawLength <= table.size - offset - 4);
                visit(static_cast<GIntBig>(block * blockSize + i + 1));
                ++live;
            }
        }
        ++physicalBlock;
    }
    checkIndex(physicalBlock == blocks && (static_cast<uint64_t>(expected) == live ||
               static_cast<uint64_t>(expected) == live + deleted));
    result.Set("supported", true);
    result.Add("deletedSlots", static_cast<GIntBig>(deleted));
    return result;
}

static CPLJSONObject fileGdbFids(const fs::path& path, const std::string& name) {
    CPLJSONArray fids;
    auto result = scanFileGdbFids(path, name, [&](GIntBig fid) { fids.Add(std::to_string(fid)); });
    if (result.GetBool("supported")) result.Add("fids", fids);
    return result;
}

static std::string utf8(const wchar_t* value) {
    const int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, nullptr, 0, nullptr, nullptr);
    if (bytes <= 0) throw std::runtime_error("Invalid Unicode argument");
    std::string result(bytes, '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, result.data(), bytes, nullptr, nullptr))
        throw std::runtime_error("Invalid Unicode argument");
    result.pop_back();
    return result;
}

static GIntBig readFid(const wchar_t* value) {
    const std::wstring text(value);
    if (text.empty() || text.find_first_not_of(L"0123456789") != std::wstring::npos)
        throw std::runtime_error("Invalid feature ID");
    return std::stoll(text);
}

static CPLJSONObject properties(const OGRFeature& feature) {
    CPLJSONObject result;
    for (int index = 0; index < feature.GetFieldCount(); ++index) {
        const auto* field = feature.GetFieldDefnRef(index);
        const auto name = field->GetNameRef();
        if (!feature.IsFieldSetAndNotNull(index)) {
            result.AddNull(name);
            continue;
        }
        CPLJSONArray value;
        switch (field->GetType()) {
        case OFTInteger:
            if (field->GetSubType() == OFSTBoolean)
                value.Add(feature.GetFieldAsInteger(index) != 0);
            else
                value.Add(feature.GetFieldAsInteger(index));
            break;
        case OFTInteger64:
            value.Add(feature.GetFieldAsInteger64(index));
            break;
        case OFTReal: {
            const auto number = feature.GetFieldAsDouble(index);
            if (!std::isfinite(number)) {
                result.AddNull(name);
                continue;
            }
            value.Add(number);
            break;
        }
        case OFTDate:
        case OFTTime:
        case OFTDateTime: {
            const auto* formatted = feature.GetFieldAsISO8601DateTime(index, nullptr);
            value.Add(formatted ? formatted : feature.GetFieldAsString(index));
            break;
        }
        case OFTIntegerList:
        case OFTInteger64List:
        case OFTRealList:
        case OFTStringList: {
            std::unique_ptr<char, decltype(&CPLFree)> serialized(feature.GetFieldAsSerializedJSon(index), CPLFree);
            CPLJSONDocument json;
            if (!serialized || !json.LoadMemory(serialized.get()))
                throw std::runtime_error("Cannot serialize list field");
            value.Add(json.GetRoot());
            break;
        }
        default:
            value.Add(feature.GetFieldAsString(index));
        }
        result.AddNoSplitName(name, value[0]);
    }
    return result;
}

using Dataset = std::unique_ptr<GDALDataset, decltype(&GDALClose)>;
using Feature = std::unique_ptr<OGRFeature, decltype(&OGRFeature::DestroyFeature)>;
using Geometry = std::unique_ptr<OGRGeometry, decltype(&OGRGeometryFactory::destroyGeometry)>;

static Feature featureByFid(OGRLayer& layer, GIntBig fid) {
    Feature feature(layer.GetFeature(fid), OGRFeature::DestroyFeature);
    if (!feature || feature->GetFID() != fid)
        throw std::runtime_error("Requested source FID is missing or has changed");
    return feature;
}

static void visitFeatures(OGRLayer& source, const fs::path& path, const fs::path* fids,
                          const std::function<void(const OGRFeature&)>& visit) {
    if (fids) {
        std::ifstream input(*fids);
        if (!input) throw std::runtime_error("Cannot read selected source FIDs");
        for (std::string row; std::getline(input, row);) {
            if (row.empty() || row.find_first_not_of("0123456789") != std::string::npos)
                throw std::runtime_error("Invalid source FID in selection");
            visit(*featureByFid(source, std::stoll(row)));
        }
        if (!input.eof()) throw std::runtime_error("Incomplete selected FID input");
        return;
    }
    if (scanFileGdbFids(path, source.GetName(), [&](GIntBig fid) {
        visit(*featureByFid(source, fid));
    }).GetBool("supported")) return;
    CPLErrorReset();
    while (auto* raw = source.GetNextFeature()) visit(*Feature(raw, OGRFeature::DestroyFeature));
    if (CPLGetLastErrorType() >= CE_Failure) throw std::runtime_error("Incomplete original feature read");
}

static constexpr const char* graphicsLayerName = "graphics";
static constexpr const char* graphicsIdentifier = "ZEROGIS Graphics v1";

static CPLJSONObject writeGraphics(const std::string& output, OGRLayer* source,
                                   const fs::path& path, const fs::path* fids, bool append) {
    auto* driver = GetGDALDriverManager()->GetDriverByName("GPKG");
    if (!driver) throw std::runtime_error("GeoPackage driver is unavailable");
    const char* drivers[] = {"GPKG", nullptr};
    Dataset target(append ? static_cast<GDALDataset*>(GDALOpenEx(output.c_str(), GDAL_OF_VECTOR | GDAL_OF_UPDATE,
        drivers, nullptr, nullptr)) : driver->Create(output.c_str(), 0, 0, 0, GDT_Unknown, nullptr), GDALClose);
    if (!target) throw std::runtime_error("Cannot open graphics GeoPackage");
    OGRSpatialReference wgs84;
    if (wgs84.importFromEPSG(4326) != OGRERR_NONE) throw std::runtime_error("Cannot load EPSG:4326");
    wgs84.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
    const auto* inputCrs = source ? source->GetSpatialRef() : &wgs84;
    if (!inputCrs || inputCrs->IsEmpty()) throw std::runtime_error("Source CRS is undefined");
    CPLStringList options;
    options.SetNameValue("IDENTIFIER", graphicsIdentifier);
    options.SetNameValue("SPATIAL_INDEX", "YES");
    auto* layer = append ? target->GetLayerByName(graphicsLayerName) :
        target->CreateLayer(graphicsLayerName, inputCrs, wkbUnknown, options.List());
    if (!layer) throw std::runtime_error("Cannot find graphics layer");
    if (append) {
        const auto* marker = layer->GetMetadataItem("IDENTIFIER");
        if (!marker || std::string(marker) != graphicsIdentifier || !layer->GetSpatialRef() ||
            layer->GetSpatialRef()->IsEmpty()) throw std::runtime_error("Not a ZEROGIS graphics data source");
    }
    GIntBig written = 0, skipped = 0;
    if (source) {
        std::unique_ptr<OGRCoordinateTransformation, decltype(&OCTDestroyCoordinateTransformation)> transform(
            nullptr, OCTDestroyCoordinateTransformation);
        if (append) {
            std::unique_ptr<OGRSpatialReference> original(inputCrs->Clone()), destination(layer->GetSpatialRef()->Clone());
            original->SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
            destination->SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
            transform.reset(OGRCreateCoordinateTransformation(original.get(), destination.get()));
            if (!transform) throw std::runtime_error("Cannot create graphics coordinate transform");
        }
        auto check = [](OGRErr result) {
            if (result != OGRERR_NONE) throw std::runtime_error("Cannot write graphics GeoPackage transaction");
        };
        check(target->StartTransaction());
        try {
            visitFeatures(*source, path, fids, [&](const OGRFeature& feature) {
                const auto* shape = feature.GetGeometryRef();
                if (!shape || shape->IsEmpty()) { ++skipped; return; }
                Geometry geometry(shape->getLinearGeometry(), OGRGeometryFactory::destroyGeometry);
                if (!geometry || (transform && geometry->transform(transform.get()) != OGRERR_NONE))
                    throw std::runtime_error("Cannot transform original source geometry");
                geometry->flattenTo2D();
                Feature graphic(OGRFeature::CreateFeature(layer->GetLayerDefn()), OGRFeature::DestroyFeature);
                check(graphic->SetGeometryDirectly(geometry.release()));
                check(layer->CreateFeature(graphic.get()));
                ++written;
                if (!append && written % 8192 == 0) {
                    check(target->CommitTransaction());
                    check(target->StartTransaction());
                }
            });
            check(target->CommitTransaction());
        } catch (...) {
            target->RollbackTransaction();
            throw;
        }
    }
    const auto total = layer->GetFeatureCount(FALSE);
    if (total < 0 || (!append && total != written)) throw std::runtime_error("Graphics output count mismatch");
    if (target->Close() != CE_None) throw std::runtime_error("Cannot finalize graphics GeoPackage");
    CPLJSONObject result;
    result.Add("exported", written);
    result.Add("skipped", skipped);
    result.Add("total", total);
    return result;
}

static CPLJSONObject geometryByFid(OGRLayer& layer, int count, wchar_t** values) {
    const auto* reference = layer.GetSpatialRef();
    if (!reference || reference->IsEmpty()) throw std::runtime_error("Source CRS is undefined");
    std::unique_ptr<OGRSpatialReference> source(reference->Clone());
    OGRSpatialReference target;
    if (target.importFromEPSG(4326) != OGRERR_NONE) throw std::runtime_error("Cannot load EPSG:4326");
    source->SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
    target.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER);
    std::unique_ptr<OGRCoordinateTransformation, decltype(&OCTDestroyCoordinateTransformation)> transform(
        OGRCreateCoordinateTransformation(source.get(), &target), OCTDestroyCoordinateTransformation);
    if (!transform) throw std::runtime_error("Cannot create EPSG:4326 transform");
    CPLJSONArray features;
    size_t bytes = 0;
    for (int i = 0; i < count; ++i) {
        const auto fid = readFid(values[i]);
        const auto feature = featureByFid(layer, fid);
        CPLJSONObject row;
        row.Add("id", std::to_string(fid));
        const auto* original = feature->GetGeometryRef();
        if (!original || original->IsEmpty()) {
            row.AddNull("geometry");
        } else {
            Geometry geometry(original->getLinearGeometry(), OGRGeometryFactory::destroyGeometry);
            if (!geometry || geometry->transform(transform.get()) != OGRERR_NONE)
                throw std::runtime_error("Cannot transform original feature geometry");
            geometry->flattenTo2D();
            const std::unique_ptr<char, decltype(&CPLFree)> serialized(geometry->exportToJson(), CPLFree);
            CPLJSONDocument json;
            if (!serialized || !json.LoadMemory(serialized.get())) throw std::runtime_error("Cannot encode source geometry");
            bytes += std::char_traits<char>::length(serialized.get());
            if (bytes > 16 * 1024 * 1024) throw std::runtime_error("Geometry batch exceeds 16 MiB");
            row.Add("geometry", json.GetRoot());
        }
        features.Add(row);
    }
    CPLJSONObject result;
    result.Add("features", features);
    return result;
}

static void writeDxf(OGRLayer& source, const fs::path& path, const std::string& output,
                     int count, wchar_t** values) {
    auto* driver = GetGDALDriverManager()->GetDriverByName("DXF");
    if (!driver) throw std::runtime_error("DXF driver is unavailable");
    Dataset target(driver->Create(output.c_str(), 0, 0, 0, GDT_Unknown, nullptr), GDALClose);
    if (!target) throw std::runtime_error("Cannot create DXF");
    auto* layer = target->CreateLayer("entities", nullptr, wkbUnknown, nullptr);
    if (!layer) throw std::runtime_error("Cannot create DXF entity layer");
    auto write = [&](const OGRFeature& feature) {
        const auto* original = feature.GetGeometryRef();
        if (!original || original->IsEmpty()) return;
        Feature entity(OGRFeature::CreateFeature(layer->GetLayerDefn()), OGRFeature::DestroyFeature);
        entity->SetGeometryDirectly(original->getLinearGeometry());
        if (layer->CreateFeature(entity.get()) != OGRERR_NONE)
            throw std::runtime_error("Cannot write original geometry as a DXF entity");
    };
    if (count) {
        for (int i = 0; i < count; ++i) write(*featureByFid(source, readFid(values[i])));
    } else {
        const auto slots = fileGdbFids(path, source.GetName());
        if (slots.GetBool("supported")) {
            for (const auto& item : slots.GetArray("fids"))
                write(*featureByFid(source, std::stoll(item.ToString())));
        } else {
            CPLErrorReset();
            while (auto* raw = source.GetNextFeature()) write(*Feature(raw, OGRFeature::DestroyFeature));
            if (CPLGetLastErrorType() >= CE_Failure) throw std::runtime_error("Incomplete DXF source read");
        }
    }
    if (target->Close() != CE_None) throw std::runtime_error("Cannot finalize DXF file");
}

int wmain(int argc, wchar_t** argv) {
    try {
        if (argc < 3) throw std::runtime_error("Expected dataset, layer and source FIDs");
        GDALAllRegister();
        const std::wstring mode(argv[1]);
        if (mode == L"--graphics-create" && argc == 3) {
            std::cout << writeGraphics(utf8(argv[2]), nullptr, {}, nullptr, false).Format(CPLJSONObject::PrettyFormat::Plain) << '\n';
            return 0;
        }
        if (argc < 4) throw std::runtime_error("Expected dataset, layer and source FIDs");
        if (argc == 4 && std::wstring(argv[1]) == L"--filegdb-fids") {
            std::cout << fileGdbFids(fs::path(argv[2]), utf8(argv[3])).Format(CPLJSONObject::PrettyFormat::Plain) << '\n';
            return 0;
        }
        const bool geometry = mode == L"--geometry", dxf = mode == L"--dxf";
        const bool append = mode == L"--graphics-append", graphics = mode == L"--graphics-write" || append;
        const int sourceArgument = geometry || dxf || graphics ? 2 : 1;
        const int startFids = sourceArgument + 2 + (dxf ? 1 : 0);
        const int count = argc - startFids;
        if (graphics ? (argc < 5 || argc > (append ? 5 : 6)) :
            (count < (dxf ? 0 : 1) || count > (dxf ? 1000 : 500)))
            throw std::runtime_error("Invalid source FID batch size");
        const auto path = utf8(argv[sourceArgument]);
        const auto name = utf8(argv[sourceArgument + 1]);
        Dataset dataset(
            static_cast<GDALDataset*>(GDALOpenEx(path.c_str(), GDAL_OF_VECTOR | GDAL_OF_READONLY,
                                                nullptr, nullptr, nullptr)), GDALClose);
        if (!dataset) throw std::runtime_error("Cannot open vector dataset");
        auto* layer = dataset->GetLayerByName(name.c_str());
        if (!layer) throw std::runtime_error("Vector layer not found");
        if (graphics) {
            const fs::path selection = argc == 6 ? fs::path(argv[5]) : fs::path();
            std::cout << writeGraphics(utf8(argv[4]), layer, fs::path(argv[2]),
                selection.empty() ? nullptr : &selection, append).Format(CPLJSONObject::PrettyFormat::Plain) << '\n';
            return 0;
        }
        if (geometry) {
            std::cout << geometryByFid(*layer, count, argv + startFids).Format(CPLJSONObject::PrettyFormat::Plain) << '\n';
            return 0;
        }
        if (dxf) {
            writeDxf(*layer, fs::path(argv[sourceArgument]), utf8(argv[sourceArgument + 2]), count, argv + startFids);
            return 0;
        }
        const char* ignored[] = {"OGR_GEOMETRY", nullptr};
        if (layer->TestCapability(OLCIgnoreFields)) layer->SetIgnoredFields(ignored);

        CPLJSONArray features;
        for (int argument = 3; argument < argc; ++argument) {
            const auto fid = readFid(argv[argument]);
            std::unique_ptr<OGRFeature, decltype(&OGRFeature::DestroyFeature)> feature(
                layer->GetFeature(fid), OGRFeature::DestroyFeature);
            if (!feature) continue;
            if (feature->GetFID() != fid) throw std::runtime_error("Vector driver returned a different FID");
            CPLJSONObject row;
            row.Add("id", fid);
            row.Add("properties", properties(*feature));
            features.Add(row);
        }
        CPLJSONObject collection;
        collection.Add("type", "FeatureCollection");
        collection.Add("features", features);
        std::cout << collection.Format(CPLJSONObject::PrettyFormat::Plain) << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
