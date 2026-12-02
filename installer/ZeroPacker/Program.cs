using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

if (args.Length < 1)
{
    PrintUsage();
    return 2;
}

string mode = args[0].ToLowerInvariant();
if (mode == "full")
{
    if (args.Length < 6) { PrintUsage(); return 2; }
    string stubExe = Path.GetFullPath(args[1]);
    string releaseDir = Path.GetFullPath(args[2]);
    string redistDir = Path.GetFullPath(args[3]);
    string outputExe = Path.GetFullPath(args[4]);
    string version = args[5];
    string? exportManifestPath = args.Length >= 7 && !string.IsNullOrWhiteSpace(args[6]) ? Path.GetFullPath(args[6]) : null;
    return PackFull(stubExe, releaseDir, redistDir, outputExe, version, exportManifestPath);
}
else if (mode == "patch")
{
    if (args.Length < 6) { PrintUsage(); return 2; }
    string stubExe = Path.GetFullPath(args[1]);
    string baseManifestPath = Path.GetFullPath(args[2]);
    string newReleaseDir = Path.GetFullPath(args[3]);
    string outputExe = Path.GetFullPath(args[4]);
    string newVersion = args[5];
    string? exportManifestPath = args.Length >= 7 && !string.IsNullOrWhiteSpace(args[6]) ? Path.GetFullPath(args[6]) : null;
    return PackPatch(stubExe, baseManifestPath, newReleaseDir, outputExe, newVersion, exportManifestPath);
}
else
{
    PrintUsage();
    return 2;
}

static void PrintUsage()
{
    Console.Error.WriteLine("Usage:");
    Console.Error.WriteLine("  ZeroPacker full  <stubExe> <releaseDir> <redistDir> <outputExe> <version> [exportManifestJson]");
    Console.Error.WriteLine("  ZeroPacker patch <stubExe> <baseManifestJson> <newReleaseDir> <outputExe> <newVersion> [exportManifestJson]");
}

static bool IsIgnoredAppRel(string rel) =>
    rel.Contains("/__pycache__/", StringComparison.OrdinalIgnoreCase) ||
    rel.EndsWith(".pyc", StringComparison.OrdinalIgnoreCase) ||
    rel.StartsWith("logs/", StringComparison.OrdinalIgnoreCase) ||
    rel.StartsWith("cache/", StringComparison.OrdinalIgnoreCase) ||
    rel.StartsWith("edit-workspaces/", StringComparison.OrdinalIgnoreCase) ||
    rel.StartsWith("workspace/", StringComparison.OrdinalIgnoreCase) ||
    rel.StartsWith("output/", StringComparison.OrdinalIgnoreCase) ||
    rel.Equals(".zerogis-manifest.json", StringComparison.OrdinalIgnoreCase) ||
    rel.Equals("Uninstall-ZEROGIS.ps1", StringComparison.OrdinalIgnoreCase) ||
    rel.Equals("Uninstall-ZEROGIS.cmd", StringComparison.OrdinalIgnoreCase);

static Dictionary<string, (string FullPath, long Size, string Sha256)> ScanRelease(string releaseDir)
{
    var map = new Dictionary<string, (string, long, string)>(StringComparer.OrdinalIgnoreCase);
    var allFiles = Directory.EnumerateFiles(releaseDir, "*", SearchOption.AllDirectories)
        .OrderBy(p => p, StringComparer.OrdinalIgnoreCase)
        .ToList();
    int i = 0;
    foreach (var fp in allFiles)
    {
        i++;
        string rel = Path.GetRelativePath(releaseDir, fp).Replace('\\', '/');
        if (IsIgnoredAppRel(rel)) continue;
        var fi = new FileInfo(fp);
        using var fs = File.OpenRead(fp);
        string sha = Convert.ToHexString(SHA256.HashData(fs));
        map[rel] = (fp, fi.Length, sha);
        if (i % 1000 == 0 || i == allFiles.Count)
            Console.WriteLine($"[ZeroPacker] Scanned {i}/{allFiles.Count} release files...");
    }
    return map;
}

static void ExportBaselineManifest(string path, string version, Dictionary<string, (string FullPath, long Size, string Sha256)> scanned)
{
    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
    var baseline = new InstalledManifest(
        Version: version,
        UpdatedAtUtc: DateTime.UtcNow.ToString("O"),
        Files: scanned.OrderBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
                      .ToDictionary(kv => kv.Key, kv => new InstalledFileInfo(kv.Value.Sha256, kv.Value.Size))
    );
    File.WriteAllText(path, JsonSerializer.Serialize(baseline, new JsonSerializerOptions { WriteIndented = false }), new UTF8Encoding(false));
    Console.WriteLine($"[ZeroPacker] Exported baseline manifest: {path} ({baseline.Files.Count} files)");
}

static int PackFull(string stubExe, string releaseDir, string redistDir, string outputExe, string version, string? exportManifestPath)
{
    var scanned = ScanRelease(releaseDir);
    if (exportManifestPath != null)
        ExportBaselineManifest(exportManifestPath, version, scanned);

    var appEntries = scanned.OrderBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
        .Select(kv => (Rel: kv.Key, FullPath: kv.Value.FullPath, Size: kv.Value.Size, Sha256: kv.Value.Sha256, Kind: "app"))
        .ToList();

    var redistEntries = new List<(string Rel, string FullPath, long Size, string Sha256, string Kind)>();
    if (Directory.Exists(redistDir))
    {
        foreach (var fp in Directory.EnumerateFiles(redistDir, "*", SearchOption.AllDirectories).OrderBy(p => p, StringComparer.OrdinalIgnoreCase))
        {
            string rel = Path.GetRelativePath(redistDir, fp).Replace('\\', '/');
            var fi = new FileInfo(fp);
            using var fs = File.OpenRead(fp);
            string sha = Convert.ToHexString(SHA256.HashData(fs));
            redistEntries.Add((rel, fp, fi.Length, sha, "redist"));
        }
    }

    return WriteOverlayExe(stubExe, outputExe, "full", "", version, appEntries.Concat(redistEntries).ToList(), new List<string>());
}

static int PackPatch(string stubExe, string baseManifestPath, string newReleaseDir, string outputExe, string newVersion, string? exportManifestPath)
{
    var baseManifest = JsonSerializer.Deserialize<InstalledManifest>(File.ReadAllText(baseManifestPath))
        ?? throw new InvalidOperationException($"无法解析基线清单：{baseManifestPath}");

    var scanned = ScanRelease(newReleaseDir);
    if (exportManifestPath != null)
        ExportBaselineManifest(exportManifestPath, newVersion, scanned);

    var changedEntries = new List<(string Rel, string FullPath, long Size, string Sha256, string Kind)>();
    foreach (var kv in scanned.OrderBy(k => k.Key, StringComparer.OrdinalIgnoreCase))
    {
        if (!baseManifest.Files.TryGetValue(kv.Key, out var oldInfo) ||
            !oldInfo.Sha256.Equals(kv.Value.Sha256, StringComparison.OrdinalIgnoreCase))
        {
            changedEntries.Add((kv.Key, kv.Value.FullPath, kv.Value.Size, kv.Value.Sha256, "app"));
        }
    }

    var deletedFiles = baseManifest.Files.Keys
        .Where(k => !scanned.ContainsKey(k))
        .OrderBy(k => k, StringComparer.OrdinalIgnoreCase)
        .ToList();

    Console.WriteLine($"[ZeroPacker] Patch diff ({baseManifest.Version} -> {newVersion}): Changed/Added={changedEntries.Count}, Deleted={deletedFiles.Count}");
    return WriteOverlayExe(stubExe, outputExe, "patch", baseManifest.Version, newVersion, changedEntries, deletedFiles);
}

static int WriteOverlayExe(
    string stubExe,
    string outputExe,
    string packageKind,
    string baseVersion,
    string version,
    List<(string Rel, string FullPath, long Size, string Sha256, string Kind)> entries,
    List<string> deletedFiles)
{
    Directory.CreateDirectory(Path.GetDirectoryName(outputExe)!);
    string tempOut = outputExe + ".tmp";

    var blobs = new List<BlobRecord>();
    var hashToBlobId = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
    var files = new List<FileRecord>();
    long totalRawBytes = 0;
    long uniqueRawBytes = 0;

    using (var outStream = new FileStream(tempOut, FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024))
    {
        using (var stubStream = File.OpenRead(stubExe))
            stubStream.CopyTo(outStream);

        long payloadStart = outStream.Position;
        int idx = 0;
        foreach (var e in entries)
        {
            idx++;
            totalRawBytes += e.Size;

            if (!hashToBlobId.TryGetValue(e.Sha256, out int blobId))
            {
                blobId = blobs.Count;
                hashToBlobId[e.Sha256] = blobId;
                uniqueRawBytes += e.Size;

                long blobOffset = outStream.Position;
                bool compress = e.Kind == "app" && e.Size > 64 &&
                    !e.Rel.EndsWith(".png", StringComparison.OrdinalIgnoreCase) &&
                    !e.Rel.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) &&
                    !e.Rel.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) &&
                    !e.Rel.EndsWith(".gz", StringComparison.OrdinalIgnoreCase);

                using (var src = File.OpenRead(e.FullPath))
                {
                    if (compress)
                    {
                        using var ds = new DeflateStream(outStream, CompressionLevel.Optimal, leaveOpen: true);
                        src.CopyTo(ds, 256 * 1024);
                    }
                    else
                    {
                        src.CopyTo(outStream, 256 * 1024);
                    }
                }
                long compSize = outStream.Position - blobOffset;
                blobs.Add(new BlobRecord(blobId, blobOffset, compSize, e.Size, compress ? 1 : 0));
            }

            files.Add(new FileRecord(e.Rel, e.Kind, blobId, e.Size, e.Sha256));
            if (idx % 500 == 0 || idx == entries.Count)
                Console.WriteLine($"[ZeroPacker] Packed {idx}/{entries.Count} files...");
        }

        var manifestObj = new PackageManifest(
            Version: version,
            AppName: "ZEROGIS",
            PackageKind: packageKind,
            BaseVersion: baseVersion,
            TotalRawBytes: totalRawBytes,
            UniqueRawBytes: uniqueRawBytes,
            Blobs: blobs,
            Files: files,
            DeletedFiles: deletedFiles
        );
        byte[] manifestBytes = JsonSerializer.SerializeToUtf8Bytes(manifestObj);
        long manifestOffset = outStream.Position;
        outStream.Write(manifestBytes, 0, manifestBytes.Length);

        using (var bw = new BinaryWriter(outStream, Encoding.ASCII, leaveOpen: true))
        {
            bw.Write(payloadStart);
            bw.Write(manifestOffset);
            bw.Write(manifestBytes.Length);
            bw.Write(Encoding.ASCII.GetBytes("ZPKG"));
        }
    }

    if (File.Exists(outputExe)) File.Delete(outputExe);
    File.Move(tempOut, outputExe);
    var outInfo = new FileInfo(outputExe);
    Console.WriteLine($"[ZeroPacker] DONE ({packageKind}): {outputExe}");
    Console.WriteLine($"[ZeroPacker] Files={files.Count}, Deleted={deletedFiles.Count}, UniqueBlobs={blobs.Count}, Raw={totalRawBytes/1048576.0:N2}MB, OutputExe={outInfo.Length/1048576.0:N2}MB");
    return 0;
}

record BlobRecord(int Id, long Offset, long CompressedSize, long RawSize, int Method);
record FileRecord(string Path, string Kind, int BlobId, long Size, string Sha256);
record PackageManifest(
    string Version,
    string AppName,
    string PackageKind,
    string BaseVersion,
    long TotalRawBytes,
    long UniqueRawBytes,
    List<BlobRecord> Blobs,
    List<FileRecord> Files,
    List<string> DeletedFiles);
record InstalledFileInfo(string Sha256, long Size);
record InstalledManifest(string Version, string UpdatedAtUtc, Dictionary<string, InstalledFileInfo> Files);
