using KncWX2Server.Core.Logging;
using KncWX2Server.Core.Scripting;
using MoonSharp.Interpreter;

namespace KncWX2Server.CenterServer;

/// <summary>
/// Client dungeon catalogue metadata, not a dungeon stage/NPC runtime.
/// Uses the supplied Enum.lua, never the synthetic fallback enum values.
/// </summary>
public sealed class KClientDungeonCatalog
{
    public sealed record Entry(int DungeonId, string DataFileName, int MinLevel, int MaxLevel, int NpcLevel, int RequiredSpirit);
    private Dictionary<int, Entry> _entries = new();
    public IReadOnlyDictionary<int, Entry> Entries => _entries;
    public IReadOnlyList<string> MissingFiles { get; private set; } = Array.Empty<string>();
    public IReadOnlyList<string> ArchivedOnlyFiles { get; private set; } = Array.Empty<string>();

    public static string? FindClientScriptRoot()
    {
        foreach (string start in new[] { Directory.GetCurrentDirectory(), AppContext.BaseDirectory })
        {
            for (string? dir = start; dir != null; dir = Directory.GetParent(dir)?.FullName)
            {
                foreach (string root in new[] { Path.Combine(dir, "ClientScript"), Path.Combine(dir, "KncWX2Server_CS", "ClientScript") })
                    if (File.Exists(Path.Combine(root, "Major", "Enum.lua")) && File.Exists(Path.Combine(root, "Dungeon", "DungeonData.lua")))
                        return root;
            }
        }
        return null;
    }

    public bool Load(string root)
    {
        string enumPath = Path.Combine(root, "Major", "Enum.lua");
        string dungeonDir = Path.Combine(root, "Dungeon");
        string dataPath = Path.Combine(dungeonDir, "DungeonData.lua");
        var script = new KScriptManager();
        if (!script.DoFile(enumPath) || script.Lua.Globals.Get("DUNGEON_ID").Type != DataType.Table)
        {
            KLog.Cerr("[ClientDungeonCatalog] Enum.lua failed or DUNGEON_ID is missing; retaining previous catalogue.");
            return false;
        }

        var entries = new Dictionary<int, Entry>();
        int invalid = 0;
        Table? proxy = null;
        proxy = script.CreateLuaProxy("g_pDungeonManager", methods =>
        {
            methods["AddDefaultRoomTitle_LUA"] = DynValue.NewCallback((_, _) => DynValue.Nil);
            methods["AddDungeonData"] = DynValue.NewCallback((_, args) =>
            {
                var t = KScriptManager.ArgTable(args, KScriptManager.ArgStart(args, proxy!));
                if (t == null) { invalid++; return DynValue.Nil; }
                var id = t.Get("dungeonID");
                var file = t.Get("dataFileName");
                if (id.Type != DataType.Number || file.Type != DataType.String || string.IsNullOrWhiteSpace(file.String) ||
                    file.String.Contains('/') || file.String.Contains('\\') || file.String is "." or "..")
                {
                    invalid++;
                    return DynValue.Nil;
                }
                static int Number(Table table, string name) => table.Get(name).Type == DataType.Number ? (int)table.Get(name).Number : 0;
                var entry = new Entry((int)id.Number, file.String, Number(t, "m_MinLevel"), Number(t, "m_MaxLevel"), Number(t, "m_NPCLevel"), Number(t, "requireSpirit"));
                entries.TryAdd(entry.DungeonId, entry); // C++ std::map::insert keeps the first entry.
                return DynValue.Nil;
            });
        });
        if (!script.DoFile(dataPath) || entries.Count == 0 || invalid != 0)
        {
            KLog.Cerr($"[ClientDungeonCatalog] DungeonData.lua failed or has {invalid} invalid entries; retaining previous catalogue.");
            return false;
        }

        // KAutoPath recursively searches the configured ClientScript tree, including
        // Not_Use. Report archive-only files separately rather than assuming they
        // are missing or silently declaring them production-ready.
        var files = Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories)
            .GroupBy(path => Path.GetFileName(path), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.ToArray(), StringComparer.OrdinalIgnoreCase);
        var names = entries.Values.Select(e => e.DataFileName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var missing = names.Where(name => !files.ContainsKey(name)).OrderBy(name => name, StringComparer.OrdinalIgnoreCase).ToArray();
        var archived = names.Where(name => files.TryGetValue(name, out var paths) && paths.All(path =>
            Path.GetRelativePath(root, path).Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                .Any(part => part.Equals("Not_Use", StringComparison.OrdinalIgnoreCase))))
            .OrderBy(name => name, StringComparer.OrdinalIgnoreCase).ToArray();
        _entries = entries;
        MissingFiles = missing;
        ArchivedOnlyFiles = archived;
        KLog.Cout($"[ClientDungeonCatalog] Loaded {entries.Count} metadata entries from {dataPath}; {missing.Length} referenced files missing, {archived.Length} only in Not_Use. Stage/NPC parsing is not implemented.");
        foreach (string name in missing)
            KLog.Cwarn($"[ClientDungeonCatalog] Missing dungeon file: {name}");
        foreach (string name in archived)
            KLog.Cwarn($"[ClientDungeonCatalog] Dungeon file only under Not_Use: {name}");
        return true;
    }
}
