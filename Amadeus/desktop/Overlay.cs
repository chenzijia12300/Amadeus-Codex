// Amadeus × Codex, 2026-12-29. GPL-3.0-only.
// This build reads the user's verified original file as data only.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.IO.MemoryMappedFiles;
using System.Linq;
using System.Security.Cryptography;
using System.Windows.Forms;

internal static class Overlay {
    const string FileName = "Amadeus-v1.0.1-win-x64.exe";
    static string source;

    public static bool SelectOriginal(IWin32Window owner) {
        source = Path.Combine(Program.ExeDir, FileName);
        if (File.Exists(source)) return true;
        if (Program.Testing) throw new FileNotFoundException("缺少原版 " + FileName);
        using (var dialog = new OpenFileDialog()) {
            dialog.Title = "首次启动 · 选择已获准使用的原版 Amadeus v1.0.1（只读）";
            dialog.Filter = "Amadeus v1.0.1 (*.exe)|*.exe";
            dialog.FileName = FileName;
            dialog.CheckFileExists = true;
            dialog.RestoreDirectory = true;
            if (dialog.ShowDialog(owner) != DialogResult.OK) return false;
            source = dialog.FileName;
            return true;
        }
    }

    static string Digest(Stream input) {
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
    }

    // The source stays open read-only from verification to the last extracted byte.
    // Map just its ZIP stream. Do not load an assembly or execute the original.
    public static void WithOriginal(ZipArchive patch, Action<IEnumerable<ZipArchiveEntry>> install) {
        using (var file = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            if (file.Length != Package.OriginalSize || Digest(file) != Package.OriginalHash)
                throw new InvalidDataException("原版文件校验不符。请使用上游发布的完整 " + FileName +
                    "，不要选择本启动器或其他改版。");
            using (var map = MemoryMappedFile.CreateFromFile(file, null, 0, MemoryMappedFileAccess.Read,
                    HandleInheritability.None, true))
            using (var view = map.CreateViewStream(Package.ZipOffset, Package.ZipLength, MemoryMappedFileAccess.Read))
            using (var original = new ZipArchive(view, ZipArchiveMode.Read)) {
                var replacements = new HashSet<string>(patch.Entries.Select(f => f.FullName), StringComparer.Ordinal);
                var entries = original.Entries.Where(f => !replacements.Contains(f.FullName)).Concat(patch.Entries).ToList();
                if (entries.Count != Package.FileCount) throw new InvalidDataException("运行文件清单不匹配。");
                install(entries);
            }
        }
    }

    // The index is pinned at build time, so a second launch needs no source EXE.
    public static bool Complete(string dir, string index) {
        using (var file = File.OpenRead(index)) {
            if (Digest(file) != Package.IndexHash) return false;
            file.Position = 0;
            using (var input = new StreamReader(file, Program.Utf8)) {
                for (int i = 0; i < Package.FileCount; i++) {
                    string[] fields = input.ReadLine().Split('\t');
                    var item = new FileInfo(Path.Combine(dir, fields[1]));
                    if (!item.Exists || item.Length != long.Parse(fields[0])) return false;
                }
                return input.ReadLine() == null;
            }
        }
    }
}
