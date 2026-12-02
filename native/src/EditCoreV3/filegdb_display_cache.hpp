#pragma once

#include <charconv>
#include <optional>

namespace gdbcache {
namespace fs = std::filesystem;
using J = CPLJSONObject;
using A = CPLJSONArray;

inline uint64_t stableHash(const std::string& value) {
    uint64_t stamp = 14695981039346656037ull;
    for (unsigned char byte : value) {
        stamp ^= byte;
        stamp *= 1099511628211ull;
    }
    return stamp;
}

inline std::string fileVersion(const fs::path& file) {
    return file.filename().u8string() + ":" +
        std::to_string(fs::last_write_time(file).time_since_epoch().count()) + ":" +
        std::to_string(fs::file_size(file));
}

inline uint64_t legacyFiles(const fs::path& source) {
    uint64_t stamp = 0;
    if (fs::is_directory(source)) {
        for (const auto& child : fs::directory_iterator(source)) {
            if (fs::is_regular_file(child.path()))
                stamp ^= stableHash(fileVersion(child.path()));
        }
    } else if (fs::is_regular_file(source)) {
        stamp = stableHash(fileVersion(source));
    }
    return stamp;
}

using Tables = std::map<std::string, std::string>;

inline Tables discoverTables(const fs::path& path) {
    const char* drivers[] = {"OpenFileGDB", nullptr};
    const char* options[] = {"LIST_ALL_TABLES=YES", nullptr};
    using Dataset = std::unique_ptr<GDALDataset, decltype(&GDALClose)>;
    Dataset db(static_cast<GDALDataset*>(GDALOpenEx(path.u8string().c_str(),
        GDAL_OF_VECTOR | GDAL_OF_READONLY, drivers, options, nullptr)), GDALClose);
    auto* catalog = db ? db->GetLayerByName("GDB_SystemCatalog") : nullptr;
    if (!catalog)
        return {};
    const int nameIndex = catalog->GetLayerDefn()->GetFieldIndex("Name");
    if (nameIndex < 0)
        return {};
    Tables result;
    while (auto* raw = catalog->GetNextFeature()) {
        const auto row = gwedit::feature(raw);
        const std::string name = row->GetFieldAsString(nameIndex);
        if (name.empty() || row->GetFID() <= 0 || row->GetFID() > 0xffffffffLL)
            return {};
        if (STARTS_WITH_CI(name.c_str(), "GDB_"))
            continue;
        char prefix[12]{};
        std::snprintf(prefix, sizeof(prefix), "a%08x", static_cast<unsigned>(row->GetFID()));
        if (!result.emplace(name, prefix).second)
            return {};
    }
    return result;
}

inline const Tables& tables(const fs::path& path) {
    struct Entry { std::string stamp; Tables names; };
    static std::map<fs::path, Entry> registry;
    const auto catalog = path / "a00000001.gdbtable";
    const auto sequence = path / "a00000001.gdbtablx";
    // Reopen the system catalog on physical replacement, even when timestamps
    // are copied by staging. The target layer fingerprint ignores this identity.
    const auto id = gweditcore::SharedGdbFiles::identity(catalog);
    const auto stamp = fileVersion(catalog) + ":" + fileVersion(sequence) + ":" + id;
    auto current = registry.find(path);
    if (current != registry.end() && current->second.stamp == stamp)
        return current->second.names;
    if (current == registry.end() && registry.size() >= 64)
        registry.erase(registry.begin());
    return registry.insert_or_assign(path, Entry{stamp, discoverTables(path)}).first->second.names;
}

inline uint64_t layerStamp(const fs::path& physical, const std::string& logical,
                           const std::string& name, const std::string& prefix) {
    const auto record = fileVersion(physical / (prefix + ".gdbtable"));
    const auto offset = fileVersion(physical / (prefix + ".gdbtablx"));
    return stableHash("gdb-layer/1\n" + logical + "\n" + name + "\n" + record + "\n" + offset);
}

inline std::optional<uint64_t> sourceStamp(const std::string& path, const std::string& name) {
    const auto physical = fs::u8path(path);
    if (!EQUAL(physical.extension().u8string().c_str(), ".gdb"))
        return std::nullopt;
    try {
        const auto& catalog = tables(physical);
        const auto row = catalog.find(name);
        if (row != catalog.end())
            return layerStamp(physical, path, name, row->second);
    } catch (const fs::filesystem_error&) {
        // Unknown catalog layout falls back to the whole-source fingerprint.
    }
    return std::nullopt;
}

inline fs::path indexFile(const std::string& path, const std::string& name) {
#ifdef _WIN32
    const wchar_t* wcache = _wgetenv(L"GW_GIS_INDEX_DIR");
    if (!wcache || !*wcache)
        return {};
    std::ostringstream stem;
    stem << std::hex << stableHash(path + "\n" + name) << ".gwi";
    return fs::path(wcache) / stem.str();
#else
    const char* cache = std::getenv("GW_GIS_INDEX_DIR");
    if (!cache || !*cache)
        return {};
    std::ostringstream stem;
    stem << std::hex << stableHash(path + "\n" + name) << ".gwi";
    return fs::u8path(cache) / stem.str();
#endif
}

inline bool hasBase(const fs::path& path, uint64_t stamp) {
    std::error_code error;
    if (path.empty() || !fs::is_regular_file(path, error))
        return false;
    const auto length = fs::file_size(path, error);
    if (error || length < 24)
        return false;
    std::ifstream stream(path, std::ios::binary);
    char magic[8]{};
    uint64_t signature = 0, count = 0;
    return stream.read(magic, 8) && std::string(magic, 8) == "GWI0001!" &&
           stream.read(reinterpret_cast<char*>(&signature), 8) && signature == stamp &&
           stream.read(reinterpret_cast<char*>(&count), 8) && count <= 100000000 &&
           length == 24 + count * 40;
}

using Overrides = std::map<GIntBig, std::optional<OGREnvelope>>;
struct Generation {
    uint64_t head;
    uint64_t base;
    Overrides geometries;
};

inline fs::path manifestFile(const fs::path& base) {
    return fs::u8path(base.u8string() + ".delta");
}

template<class Integer>
inline bool parseInteger(const std::string& value, Integer& result) {
    const auto end = value.data() + value.size();
    const auto status = std::from_chars(value.data(), end, result);
    return status.ec == std::errc() && status.ptr == end;
}

inline bool valid(const OGREnvelope& b) {
    return std::isfinite(b.MinX) && std::isfinite(b.MinY) &&
           std::isfinite(b.MaxX) && std::isfinite(b.MaxY) && b.MinX <= b.MaxX && b.MinY <= b.MaxY;
}

inline A bounds(const OGREnvelope& b) {
    A result;
    result.Add(b.MinX); result.Add(b.MinY); result.Add(b.MaxX); result.Add(b.MaxY);
    return result;
}

inline std::optional<Generation> readGeneration(const fs::path& base, uint64_t stamp) {
    if (base.empty())
        return std::nullopt;
    const auto path = manifestFile(base);
    std::error_code error;
    constexpr uint64_t maxManifestBytes = 32 * 1024 * 1024;
    if (!fs::is_regular_file(path, error) || fs::file_size(path, error) > maxManifestBytes || error)
        return std::nullopt;
    CPLJSONDocument document;
    if (!document.Load(path.u8string()))
        return std::nullopt;
    const auto root = document.GetRoot();
    if (root.GetInteger("version") != 1)
        return std::nullopt;
    for (const auto& entry : root.GetArray("generations")) {
        Generation generation{stamp, 0, {}};
        if (entry.GetString("head") != std::to_string(stamp) ||
            !parseInteger(entry.GetString("base"), generation.base) || !hasBase(base, generation.base))
            continue;
        const auto changes = entry.GetArray("geometry");
        if (!changes.IsValid())
            return std::nullopt;
        for (const auto& item : changes) {
            GIntBig fid = -1;
            if (!parseInteger(item.GetString("fid"), fid) || fid < 0 || generation.geometries.count(fid))
                return std::nullopt;
            const auto value = item["bounds"];
            if (value.GetType() == J::Type::Null) {
                generation.geometries.emplace(fid, std::nullopt);
                continue;
            }
            const auto cells = value.ToArray();
            if (cells.Size() != 4)
                return std::nullopt;
            for (const auto& coordinate : cells)
                if (coordinate.GetType() != J::Type::Double && coordinate.GetType() != J::Type::Integer &&
                    coordinate.GetType() != J::Type::Long)
                    return std::nullopt;
            OGREnvelope b;
            b.MinX = cells[0].ToDouble(); b.MinY = cells[1].ToDouble();
            b.MaxX = cells[2].ToDouble(); b.MaxY = cells[3].ToDouble();
            if (!valid(b))
                return std::nullopt;
            generation.geometries.emplace(fid, b);
        }
        return generation;
    }
    return std::nullopt;
}

inline J encode(const Generation& generation) {
    J result;
    result.Add("head", std::to_string(generation.head));
    result.Add("base", std::to_string(generation.base));
    A changes;
    for (const auto& [fid, envelope] : generation.geometries) {
        J item;
        item.Add("fid", std::to_string(fid));
        if (envelope)
            item.Add("bounds", bounds(*envelope));
        else
            item.AddNull("bounds");
        changes.Add(item);
    }
    result.Add("geometry", changes);
    return result;
}

inline bool storeGenerations(const fs::path& base, const Generation& before, const Generation& next) {
    J document;
    document.Add("version", 1);
    A generations;
    generations.Add(encode(before));
    if (before.head != next.head)
        generations.Add(encode(next));
    document.Add("generations", generations);
    const auto wire = gwedit::json(document);
    if (wire.size() > 32 * 1024 * 1024)
        return false;
    const auto final = manifestFile(base);
    const auto pending = fs::u8path(final.u8string() + ".tmp");
    const auto file = CreateFileW(pending.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                                  FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE)
        return false;
    DWORD bytes = 0;
    const bool synced = WriteFile(file, wire.data(), static_cast<DWORD>(wire.size()), &bytes, nullptr) &&
        bytes == wire.size() && FlushFileBuffers(file);
    CloseHandle(file);
    return synced && MoveFileExW(pending.c_str(), final.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

// Record both generations before the directory swap. The reader selects by
// the layer on disk, so rollback or a lost acknowledgement cannot expose
// the prepared version early.
struct Preparation {
    size_t reused = 0;
    bool identified = false;
    std::vector<std::string> otherChanges;
};
inline Preparation prepare(const fs::path& original, const fs::path& stage,
                           const std::map<std::string,Overrides>& changes) {
    const auto logical = original.u8string();
    const auto oldCatalog = tables(original);
    const auto newCatalog = tables(stage);
    Preparation outcome;
    if (oldCatalog.empty() || oldCatalog != newCatalog ||
        std::any_of(changes.begin(),changes.end(),[&](const auto& item){return !oldCatalog.count(item.first);}))
        return outcome;
    const auto legacy = legacyFiles(original);
    for (const auto& [name, prefix] : oldCatalog) {
        const auto target=changes.find(name);
        const auto oldStamp = layerStamp(original, logical, name, prefix);
        const auto newStamp = layerStamp(stage, logical, name, prefix);
        if (target==changes.end() && oldStamp != newStamp) {
            outcome.otherChanges.push_back(name);
            continue; // The driver changed this table outside the known row edits.
        }
        const auto file = indexFile(logical, name);
        if (file.empty() || !fs::is_regular_file(file))
            continue;
        auto previous = readGeneration(file, oldStamp);
        if (!previous) {
            const auto oldGlobal = legacy ^ stableHash(logical + "\n" + name);
            const auto header = hasBase(file, oldStamp) ? oldStamp : oldGlobal;
            if (!hasBase(file, header))
                continue;
            previous = Generation{oldStamp, header, {}};
        }
        if (target!=changes.end() && oldStamp == newStamp && !target->second.empty())
            continue; // Fail closed if the source has indistinguishable revisions.
        auto next = *previous;
        next.head = newStamp;
        if (target!=changes.end()) {
            for (const auto& [fid, envelope] : target->second)
                next.geometries[fid] = envelope;
        }
        if (storeGenerations(file, *previous, next))
            ++outcome.reused;
    }
    outcome.identified = true;
    return outcome;
}
inline Preparation prepare(const fs::path& original, const fs::path& stage, const std::string& target,
                           const Overrides& changed) {
    return prepare(original,stage,{{target,changed}});
}
} // namespace gdbcache
