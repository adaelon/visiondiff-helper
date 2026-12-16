using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("VisionDiff Desktop Sync Helper")]
[assembly: AssemblyDescription("Zero-memory-read local LCU & ROFL replay bridge for visiondiff.com")]
[assembly: AssemblyProduct("VisionDiff Helper")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace VisionDiffHelperApp
{
    public class MatchEntry
    {
        public string Id;
        public string Source; // "lcu" or "rofl"
        public string GameId;
        public string FilePath;
        public string FileName;
        public string Mode;
        public string Champion;
        public string Kda;
        public bool Win;
        public int DurationSec;
        public DateTime Timestamp;
        public string DisplayLine;

        public override string ToString()
        {
            return DisplayLine;
        }
    }

    public class LcuCreds
    {
        public string Port;
        public string Token;
        public string Source;
    }

    public static class BridgeCore
    {
        public static int ListenPort = 4175;
        public static string WebBaseUrl = "https://visiondiff.com/zh/";
        public static List<string> ExtraReplayDirs = new List<string>();
        public static LcuCreds ActiveCreds = null;
        public static bool LcuProcessRunning = false;
        public static bool LcuNeedsAdmin = false;
        public static string SummonerName = "";
        public static long SummonerId = 0;
        public static List<MatchEntry> CachedMatches = new List<MatchEntry>();
        public static readonly object SyncRoot = new object();

        public static bool IsAdministrator()
        {
            try
            {
                WindowsIdentity id = WindowsIdentity.GetCurrent();
                WindowsPrincipal p = new WindowsPrincipal(id);
                return p.IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch
            {
                return false;
            }
        }

        public static void InitTls()
        {
            // Enable TLS 1.2 + TLS 1.1 + TLS 1.0 for LCU localhost HTTPS
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
            ServicePointManager.ServerCertificateValidationCallback = delegate(
                object sender,
                X509Certificate cert,
                X509Chain chain,
                SslPolicyErrors errors)
            {
                HttpWebRequest req = sender as HttpWebRequest;
                if (req != null && req.RequestUri != null && req.RequestUri.Host == "127.0.0.1")
                {
                    return true; // Official Riot LCU uses a self-signed cert on 127.0.0.1
                }
                return errors == SslPolicyErrors.None;
            };
        }

        public static LcuCreds DiscoverLcu()
        {
            LcuProcessRunning = Process.GetProcessesByName("LeagueClientUx").Length > 0;
            LcuNeedsAdmin = false;

            string[] lockPaths = new string[]
            {
                @"C:\Riot Games\League of Legends\lockfile",
                @"D:\Riot Games\League of Legends\lockfile",
                @"E:\Riot Games\League of Legends\lockfile",
                @"C:\WeGameApps\英雄联盟\LeagueClient\lockfile",
                @"D:\WeGameApps\英雄联盟\LeagueClient\lockfile",
                @"E:\WeGameApps\英雄联盟\LeagueClient\lockfile",
                @"E:\lol\WeGameApps\英雄联盟\LeagueClient\lockfile",
                @"D:\lol\WeGameApps\英雄联盟\LeagueClient\lockfile"
            };

            foreach (string lf in lockPaths)
            {
                try
                {
                    if (File.Exists(lf))
                    {
                        using (FileStream fs = new FileStream(lf, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        using (StreamReader sr = new StreamReader(fs, Encoding.UTF8))
                        {
                            string txt = sr.ReadToEnd().Trim();
                            string[] parts = txt.Split(':');
                            if (parts.Length >= 4 && parts[2].Length > 0 && parts[3].Length > 0)
                            {
                                LcuCreds c = new LcuCreds();
                                c.Port = parts[2];
                                c.Token = parts[3];
                                c.Source = "lockfile";
                                return c;
                            }
                        }
                    }
                }
                catch { }
            }

            if (LcuProcessRunning)
            {
                try
                {
                    using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                        "SELECT CommandLine FROM Win32_Process WHERE Name='LeagueClientUx.exe'"))
                    {
                        foreach (ManagementObject obj in searcher.Get())
                        {
                            object cmdObj = obj["CommandLine"];
                            string cmd = cmdObj != null ? cmdObj.ToString() : "";
                            if (cmd.Length > 0)
                            {
                                Match pm = Regex.Match(cmd, @"--app-port=(\d+)");
                                Match tm = Regex.Match(cmd, @"--remoting-auth-token=([\w-]+)");
                                if (pm.Success && tm.Success)
                                {
                                    LcuCreds c = new LcuCreds();
                                    c.Port = pm.Groups[1].Value;
                                    c.Token = tm.Groups[1].Value;
                                    c.Source = "wmi";
                                    return c;
                                }
                            }
                        }
                    }
                }
                catch { }

                if (!IsAdministrator())
                {
                    LcuNeedsAdmin = true;
                }
            }

            return null;
        }

        public static string LcuGetRaw(LcuCreds creds, string route)
        {
            string url = "https://127.0.0.1:" + creds.Port + route;
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.Timeout = 4500;
            string auth = Convert.ToBase64String(Encoding.ASCII.GetBytes("riot:" + creds.Token));
            req.Headers["Authorization"] = "Basic " + auth;
            req.Accept = "application/json";

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (Stream st = resp.GetResponseStream())
            using (StreamReader sr = new StreamReader(st, Encoding.UTF8))
            {
                return sr.ReadToEnd();
            }
        }

        public static List<string> FindReplayDirs()
        {
            List<string> result = new List<string>();
            HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            List<string> candidates = new List<string>();
            foreach (string ex in ExtraReplayDirs) candidates.Add(ex);

            string envDir = Environment.GetEnvironmentVariable("LOL_REPLAYS_DIR");
            if (!string.IsNullOrEmpty(envDir)) candidates.Add(envDir);

            try
            {
                string myDocs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                if (!string.IsNullOrEmpty(myDocs))
                    candidates.Add(Path.Combine(myDocs, @"League of Legends\Replays"));
            }
            catch { }

            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"))
                {
                    if (key != null)
                    {
                        object personal = key.GetValue("Personal");
                        if (personal != null)
                        {
                            string expanded = Environment.ExpandEnvironmentVariables(personal.ToString());
                            candidates.Add(Path.Combine(expanded, @"League of Legends\Replays"));
                        }
                    }
                }
            }
            catch { }

            candidates.Add(@"C:\Users\" + Environment.UserName + @"\Documents\League of Legends\Replays");
            candidates.Add(@"D:\Documents\League of Legends\Replays");
            candidates.Add(@"E:\Documents\League of Legends\Replays");
            candidates.Add(@"E:\360MoveData\Users\" + Environment.UserName + @"\Documents\League of Legends\Replays");

            foreach (string dir in candidates)
            {
                try
                {
                    if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                    {
                        string full = Path.GetFullPath(dir);
                        if (!seen.Contains(full))
                        {
                            seen.Add(full);
                            result.Add(full);
                        }
                    }
                }
                catch { }
            }
            return result;
        }

        public static string ExtractRoflJsonBlock(byte[] buf)
        {
            if (buf == null || buf.Length < 32) return null;
            byte[] needle = Encoding.ASCII.GetBytes("\"gameLength\"");
            int idx = -1;
            int limit = buf.Length - needle.Length;
            for (int i = 0; i <= limit; i++)
            {
                if (buf[i] != needle[0]) continue;
                bool match = true;
                for (int j = 1; j < needle.Length; j++)
                {
                    if (buf[i + j] != needle[j])
                    {
                        match = false;
                        break;
                    }
                }
                if (match)
                {
                    idx = i;
                    break;
                }
            }
            if (idx < 0) return null;

            int start = idx;
            while (start > 0 && buf[start] != (byte)'{') start--;
            if (buf[start] != (byte)'{') return null;

            int depth = 0;
            bool inStr = false;
            bool esc = false;
            for (int i = start; i < buf.Length; i++)
            {
                byte ch = buf[i];
                if (inStr)
                {
                    if (esc) esc = false;
                    else if (ch == (byte)'\\') esc = true;
                    else if (ch == (byte)'"') inStr = false;
                    continue;
                }
                if (ch == (byte)'"') inStr = true;
                else if (ch == (byte)'{') depth++;
                else if (ch == (byte)'}')
                {
                    depth--;
                    if (depth == 0)
                    {
                        return Encoding.UTF8.GetString(buf, start, i - start + 1);
                    }
                }
            }
            return null;
        }

        public static string ReadRoflRawJson(string filePath)
        {
            FileInfo fi = new FileInfo(filePath);
            if (!fi.Exists || fi.Length < 64) return null;
            using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                int tailLen = (int)Math.Min(524288L, fi.Length);
                byte[] tailBuf = new byte[tailLen];
                fs.Seek(fi.Length - tailLen, SeekOrigin.Begin);
                int readTail = fs.Read(tailBuf, 0, tailLen);
                if (readTail > 0)
                {
                    string j = ExtractRoflJsonBlock(tailBuf);
                    if (j != null) return j;
                }

                int headLen = (int)Math.Min(65536L, fi.Length);
                byte[] headBuf = new byte[headLen];
                fs.Seek(0, SeekOrigin.Begin);
                int readHead = fs.Read(headBuf, 0, headLen);
                if (readHead > 0)
                {
                    return ExtractRoflJsonBlock(headBuf);
                }
            }
            return null;
        }

        private static JavaScriptSerializer MakeSerializer()
        {
            JavaScriptSerializer ser = new JavaScriptSerializer();
            ser.MaxJsonLength = int.MaxValue;
            return ser;
        }

        public static void RefreshMatches()
        {
            List<MatchEntry> list = new List<MatchEntry>();
            HashSet<string> lcuGameIds = new HashSet<string>();
            JavaScriptSerializer ser = MakeSerializer();

            LcuCreds creds = DiscoverLcu();
            ActiveCreds = creds;
            SummonerName = "";
            SummonerId = 0;

            if (creds != null)
            {
                try
                {
                    string meRaw = LcuGetRaw(creds, "/lol-summoner/v1/current-summoner");
                    Dictionary<string, object> me = ser.Deserialize<Dictionary<string, object>>(meRaw);
                    if (me != null)
                    {
                        if (me.ContainsKey("gameName") && me["gameName"] != null && me["gameName"].ToString().Length > 0)
                            SummonerName = me["gameName"].ToString();
                        else if (me.ContainsKey("displayName") && me["displayName"] != null)
                            SummonerName = me["displayName"].ToString();
                        if (me.ContainsKey("summonerId") && me["summonerId"] != null)
                            SummonerId = Convert.ToInt64(me["summonerId"]);
                    }

                    string mhRaw = LcuGetRaw(creds, "/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=12");
                    Dictionary<string, object> mh = ser.Deserialize<Dictionary<string, object>>(mhRaw);
                    if (mh != null && mh.ContainsKey("games"))
                    {
                        Dictionary<string, object> gamesWrap = mh["games"] as Dictionary<string, object>;
                        ArrayList gamesArr = gamesWrap != null && gamesWrap.ContainsKey("games")
                            ? gamesWrap["games"] as ArrayList
                            : null;
                        if (gamesArr != null)
                        {
                            foreach (object gObj in gamesArr)
                            {
                                Dictionary<string, object> g = gObj as Dictionary<string, object>;
                                if (g == null || !g.ContainsKey("gameId")) continue;
                                string gid = Convert.ToString(g["gameId"]);
                                lcuGameIds.Add(gid);

                                string gMode = g.ContainsKey("gameMode") && g["gameMode"] != null ? g["gameMode"].ToString() : "CLASSIC";
                                int dur = g.ContainsKey("gameDuration") ? Convert.ToInt32(g["gameDuration"]) : 1200;
                                long createMs = g.ContainsKey("gameCreation") ? Convert.ToInt64(g["gameCreation"]) : 0;
                                DateTime dt = createMs > 0
                                    ? new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(createMs).ToLocalTime()
                                    : DateTime.Now;

                                string kda = "0/0/0";
                                bool win = false;
                                bool hasAug = false;
                                ArrayList parts = g.ContainsKey("participants") ? g["participants"] as ArrayList : null;
                                if (parts != null && parts.Count > 0)
                                {
                                    Dictionary<string, object> p0 = parts[0] as Dictionary<string, object>;
                                    if (p0 != null && p0.ContainsKey("stats"))
                                    {
                                        Dictionary<string, object> st = p0["stats"] as Dictionary<string, object>;
                                        if (st != null)
                                        {
                                            int k = st.ContainsKey("kills") ? Convert.ToInt32(st["kills"]) : 0;
                                            int d = st.ContainsKey("deaths") ? Convert.ToInt32(st["deaths"]) : 0;
                                            int a = st.ContainsKey("assists") ? Convert.ToInt32(st["assists"]) : 0;
                                            kda = k + "/" + d + "/" + a;
                                            win = st.ContainsKey("win") && Convert.ToBoolean(st["win"]);
                                            hasAug = st.ContainsKey("playerAugment1") && Convert.ToInt32(st["playerAugment1"]) > 0;
                                        }
                                    }
                                }

                                string modeLabel = (gMode == "KIWI" || hasAug) ? "海斗 ARAM" : (gMode == "ARAM" ? "大乱斗" : "召唤师峡谷");
                                MatchEntry meEntry = new MatchEntry();
                                meEntry.Id = "lcu:" + gid;
                                meEntry.Source = "lcu";
                                meEntry.GameId = gid;
                                meEntry.Mode = (gMode == "KIWI" || hasAug) ? "HEX_ARAM" : (gMode == "ARAM" ? "ARAM" : "CLASSIC_SR");
                                meEntry.Champion = "#" + gid;
                                meEntry.Kda = kda;
                                meEntry.Win = win;
                                meEntry.DurationSec = dur;
                                meEntry.Timestamp = dt;
                                meEntry.DisplayLine = string.Format(
                                    "[完整走位+眼位] {0} · {1} · {2} ({3}) · {4}分{5:00}秒 · #{6}",
                                    dt.ToString("MM-dd HH:mm"),
                                    modeLabel,
                                    win ? "胜" : "败",
                                    kda,
                                    dur / 60,
                                    dur % 60,
                                    gid);
                                list.Add(meEntry);
                            }
                        }
                    }
                }
                catch
                {
                    ActiveCreds = null;
                }
            }

            // Scan local Replays/*.rofl files
            List<FileInfo> roflFiles = new List<FileInfo>();
            foreach (string dir in FindReplayDirs())
            {
                try
                {
                    DirectoryInfo di = new DirectoryInfo(dir);
                    foreach (FileInfo fi in di.GetFiles("*.rofl"))
                    {
                        roflFiles.Add(fi);
                    }
                }
                catch { }
            }
            roflFiles.Sort(delegate(FileInfo a, FileInfo b) { return b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc); });

            int roflAdded = 0;
            foreach (FileInfo fi in roflFiles)
            {
                if (roflAdded >= 14) break;
                Match numM = Regex.Match(fi.Name, @"(\d{8,})\.rofl$", RegexOptions.IgnoreCase);
                string gid = numM.Success ? numM.Groups[1].Value : "";
                if (gid.Length > 0 && lcuGameIds.Contains(gid)) continue;

                try
                {
                    string rawJson = ReadRoflRawJson(fi.FullName);
                    if (rawJson == null) continue;
                    Dictionary<string, object> meta = ser.Deserialize<Dictionary<string, object>>(rawJson);
                    int durSec = meta != null && meta.ContainsKey("gameLength")
                        ? (int)Math.Round(Convert.ToDouble(meta["gameLength"]) / 1000.0)
                        : 1200;

                    string champ = "Replay";
                    string kda = "";
                    bool win = false;
                    bool hasAug = false;
                    if (meta != null && meta.ContainsKey("statsJson") && meta["statsJson"] is string)
                    {
                        ArrayList players = ser.Deserialize<ArrayList>((string)meta["statsJson"]);
                        if (players != null && players.Count > 0)
                        {
                            Dictionary<string, object> focusP = players[0] as Dictionary<string, object>;
                            foreach (object po in players)
                            {
                                Dictionary<string, object> pd = po as Dictionary<string, object>;
                                if (pd == null) continue;
                                if (pd.ContainsKey("PLAYER_AUGMENT_1") && Convert.ToInt32(pd["PLAYER_AUGMENT_1"]) > 0)
                                    hasAug = true;
                                if (!string.IsNullOrEmpty(SummonerName) && pd.ContainsKey("RIOT_ID_GAME_NAME") &&
                                    Convert.ToString(pd["RIOT_ID_GAME_NAME"]) == SummonerName)
                                {
                                    focusP = pd;
                                }
                            }
                            if (focusP != null)
                            {
                                champ = focusP.ContainsKey("SKIN") ? Convert.ToString(focusP["SKIN"]) : "Hero";
                                string k = focusP.ContainsKey("CHAMPIONS_KILLED") ? Convert.ToString(focusP["CHAMPIONS_KILLED"]) : "0";
                                string d = focusP.ContainsKey("NUM_DEATHS") ? Convert.ToString(focusP["NUM_DEATHS"]) : "0";
                                string a = focusP.ContainsKey("ASSISTS") ? Convert.ToString(focusP["ASSISTS"]) : "0";
                                kda = k + "/" + d + "/" + a;
                                win = focusP.ContainsKey("WIN") && Convert.ToString(focusP["WIN"]) == "Win";
                            }
                        }
                    }

                    MatchEntry re = new MatchEntry();
                    re.Id = "rofl:" + fi.Name;
                    re.Source = "rofl";
                    re.GameId = gid;
                    re.FilePath = fi.FullName;
                    re.FileName = fi.Name;
                    re.Mode = hasAug ? "HEX_ARAM" : "CLASSIC_SR";
                    re.Champion = champ;
                    re.Kda = kda;
                    re.Win = win;
                    re.DurationSec = durSec;
                    re.Timestamp = fi.LastWriteTime;
                    re.DisplayLine = string.Format(
                        "[本地录像 .rofl] {0} · {1} · {2} {3} ({4}) · {5}",
                        fi.LastWriteTime.ToString("MM-dd HH:mm"),
                        hasAug ? "海斗 ARAM" : "对局录像",
                        champ,
                        kda,
                        win ? "胜" : "败",
                        fi.Name);
                    list.Add(re);
                    roflAdded++;
                }
                catch { }
            }

            lock (SyncRoot)
            {
                CachedMatches = list;
            }
        }

        public static string FindMatchingRoflJsonForGameId(string gameId)
        {
            if (string.IsNullOrEmpty(gameId)) return null;
            string suffix = gameId + ".rofl";
            foreach (string dir in FindReplayDirs())
            {
                try
                {
                    foreach (string fp in Directory.GetFiles(dir, "*.rofl"))
                    {
                        if (fp.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                        {
                            return ReadRoflRawJson(fp);
                        }
                    }
                }
                catch { }
            }
            return null;
        }

        public static string BuildPayloadJson(string requestedId)
        {
            MatchEntry target = null;
            lock (SyncRoot)
            {
                if (CachedMatches.Count == 0)
                {
                    RefreshMatches();
                }
                if (string.IsNullOrEmpty(requestedId) || requestedId == "latest")
                {
                    if (CachedMatches.Count > 0) target = CachedMatches[0];
                }
                else
                {
                    foreach (MatchEntry m in CachedMatches)
                    {
                        if (string.Equals(m.Id, requestedId, StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(m.GameId, requestedId, StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(m.FileName, requestedId, StringComparison.OrdinalIgnoreCase))
                        {
                            target = m;
                            break;
                        }
                    }
                }
            }

            if (target == null)
            {
                return "{\"ok\":false,\"error\":\"no_matches_found\",\"message\":\"未找到本机对局或 .rofl 录像，请先开启英雄联盟客户端或下载一把回放。\"}";
            }

            JavaScriptSerializer ser = MakeSerializer();
            if (target.Source == "lcu" && ActiveCreds != null)
            {
                string fgRaw = LcuGetRaw(ActiveCreds, "/lol-match-history/v1/games/" + target.GameId);
                string tlRaw = LcuGetRaw(ActiveCreds, "/lol-match-history/v1/game-timelines/" + target.GameId);
                string roflRaw = FindMatchingRoflJsonForGameId(target.GameId);
                StringBuilder sb = new StringBuilder();
                sb.Append("{\"ok\":true,\"kind\":\"lcu\",\"id\":");
                sb.Append(ser.Serialize(target.Id));
                sb.Append(",\"mySummonerId\":");
                sb.Append(SummonerId);
                sb.Append(",\"summonerName\":");
                sb.Append(ser.Serialize(SummonerName));
                sb.Append(",\"fullGame\":");
                sb.Append(fgRaw);
                sb.Append(",\"timeline\":");
                sb.Append(tlRaw);
                sb.Append(",\"roflJsonObj\":");
                sb.Append(roflRaw != null ? roflRaw : "null");
                sb.Append("}");
                return sb.ToString();
            }
            else
            {
                string roflRaw = ReadRoflRawJson(target.FilePath);
                if (roflRaw == null)
                {
                    return "{\"ok\":false,\"error\":\"rofl_parse_failed\",\"message\":\"无法读取 .rofl 录像结算元数据。\"}";
                }
                FileInfo fi = new FileInfo(target.FilePath);
                StringBuilder sb = new StringBuilder();
                sb.Append("{\"ok\":true,\"kind\":\"rofl\",\"id\":");
                sb.Append(ser.Serialize(target.Id));
                sb.Append(",\"fileName\":");
                sb.Append(ser.Serialize(target.FileName));
                sb.Append(",\"fileSize\":");
                sb.Append(fi.Exists ? fi.Length : 0);
                sb.Append(",\"summonerName\":");
                sb.Append(ser.Serialize(SummonerName));
                sb.Append(",\"roflJsonObj\":");
                sb.Append(roflRaw);
                sb.Append("}");
                return sb.ToString();
            }
        }

        public static string BuildPingJson()
        {
            JavaScriptSerializer ser = MakeSerializer();
            int count = 0;
            lock (SyncRoot) { count = CachedMatches.Count; }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = true;
            d["app"] = "VisionDiffHelper";
            d["version"] = "1.0.0";
            d["port"] = ListenPort;
            d["isElevated"] = IsAdministrator();
            d["lcuConnected"] = ActiveCreds != null;
            d["lcuProcessRunning"] = LcuProcessRunning;
            d["lcuNeedsAdmin"] = LcuNeedsAdmin;
            d["summonerName"] = SummonerName;
            d["summonerId"] = SummonerId;
            d["matchCount"] = count;
            return ser.Serialize(d);
        }

        public static string BuildMatchesJson()
        {
            JavaScriptSerializer ser = MakeSerializer();
            List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
            lock (SyncRoot)
            {
                foreach (MatchEntry m in CachedMatches)
                {
                    Dictionary<string, object> row = new Dictionary<string, object>();
                    row["id"] = m.Id;
                    row["source"] = m.Source;
                    row["gameId"] = m.GameId;
                    row["fileName"] = m.FileName;
                    row["mode"] = m.Mode;
                    row["champion"] = m.Champion;
                    row["kda"] = m.Kda;
                    row["win"] = m.Win;
                    row["durationSec"] = m.DurationSec;
                    row["displayLine"] = m.DisplayLine;
                    items.Add(row);
                }
            }
            Dictionary<string, object> root = new Dictionary<string, object>();
            root["ok"] = true;
            root["lcuConnected"] = ActiveCreds != null;
            root["lcuNeedsAdmin"] = LcuNeedsAdmin;
            root["summonerName"] = SummonerName;
            root["matches"] = items;
            return ser.Serialize(root);
        }
    }

    public class LocalLoopbackServer
    {
        private TcpListener _listener;
        private Thread _thread;
        private volatile bool _running;

        public bool Start(int port)
        {
            try
            {
                _listener = new TcpListener(IPAddress.Loopback, port);
                _listener.Start();
                _running = true;
                _thread = new Thread(AcceptLoop);
                _thread.IsBackground = true;
                _thread.Start();
                return true;
            }
            catch
            {
                return false;
            }
        }

        public void Stop()
        {
            _running = false;
            try { if (_listener != null) _listener.Stop(); } catch { }
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleClient(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = 4000;
                client.SendTimeout = 8000;
                using (NetworkStream ns = client.GetStream())
                {
                    byte[] reqBuf = new byte[8192];
                    int read = ns.Read(reqBuf, 0, reqBuf.Length);
                    if (read <= 0) return;
                    string rawReq = Encoding.UTF8.GetString(reqBuf, 0, read);
                    string[] lines = rawReq.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;

                    string[] first = lines[0].Split(' ');
                    if (first.Length < 2) return;
                    string method = first[0].ToUpperInvariant();
                    string rawUrl = first[1];

                    if (method == "OPTIONS")
                    {
                        WriteResponse(ns, 204, "No Content", "");
                        return;
                    }

                    string pathOnly = rawUrl;
                    string query = "";
                    int qIdx = rawUrl.IndexOf('?');
                    if (qIdx >= 0)
                    {
                        pathOnly = rawUrl.Substring(0, qIdx);
                        query = rawUrl.Substring(qIdx + 1);
                    }

                    if (pathOnly == "/ping")
                    {
                        BridgeCore.RefreshMatches();
                        WriteResponse(ns, 200, "OK", BridgeCore.BuildPingJson());
                    }
                    else if (pathOnly == "/matches")
                    {
                        BridgeCore.RefreshMatches();
                        WriteResponse(ns, 200, "OK", BridgeCore.BuildMatchesJson());
                    }
                    else if (pathOnly == "/payload")
                    {
                        string idParam = ParseQueryParam(query, "id");
                        string body = BridgeCore.BuildPayloadJson(idParam);
                        WriteResponse(ns, 200, "OK", body);
                    }
                    else
                    {
                        WriteResponse(ns, 404, "Not Found", "{\"ok\":false,\"error\":\"not_found\"}");
                    }
                }
            }
            catch (Exception ex)
            {
                try
                {
                    if (client.Connected)
                    {
                        JavaScriptSerializer ser = new JavaScriptSerializer();
                        WriteResponse(client.GetStream(), 500, "Internal Server Error",
                            "{\"ok\":false,\"error\":" + ser.Serialize(ex.Message) + "}");
                    }
                }
                catch { }
            }
            finally
            {
                try { client.Close(); } catch { }
            }
        }

        private static string ParseQueryParam(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return "";
            string[] parts = query.Split('&');
            foreach (string p in parts)
            {
                int eq = p.IndexOf('=');
                if (eq > 0)
                {
                    string k = Uri.UnescapeDataString(p.Substring(0, eq));
                    if (k == key)
                    {
                        return Uri.UnescapeDataString(p.Substring(eq + 1));
                    }
                }
            }
            return "";
        }

        private static void WriteResponse(NetworkStream ns, int code, string statusText, string jsonBody)
        {
            byte[] bodyBytes = Encoding.UTF8.GetBytes(jsonBody ?? "");
            StringBuilder hdr = new StringBuilder();
            hdr.AppendFormat("HTTP/1.1 {0} {1}\r\n", code, statusText);
            hdr.Append("Content-Type: application/json; charset=utf-8\r\n");
            hdr.Append("Access-Control-Allow-Origin: *\r\n");
            hdr.Append("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
            hdr.Append("Access-Control-Allow-Headers: Content-Type\r\n");
            hdr.Append("Access-Control-Allow-Private-Network: true\r\n");
            hdr.Append("Cache-Control: no-store\r\n");
            hdr.AppendFormat("Content-Length: {0}\r\n", bodyBytes.Length);
            hdr.Append("Connection: close\r\n\r\n");

            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr.ToString());
            ns.Write(hdrBytes, 0, hdrBytes.Length);
            if (bodyBytes.Length > 0)
            {
                ns.Write(bodyBytes, 0, bodyBytes.Length);
            }
            ns.Flush();
        }
    }

    public class MainForm : Form
    {
        private Label _statusBadge;
        private Button _adminBtn;
        private ListBox _matchList;
        private CheckBox _autoOpenChk;
        private Button _openWebBtn;
        private Button _refreshBtn;
        private Button _folderBtn;
        private System.Windows.Forms.Timer _pollTimer;
        private string _lastAutoOpenedTopId = null;

        public MainForm(bool serverStarted)
        {
            this.Text = "VisionDiff 战绩同步小助手 v1.0 · 免找文件直连网页";
            this.Size = new Size(680, 480);
            this.MinimumSize = new Size(640, 440);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(11, 17, 32);
            this.ForeColor = Color.FromArgb(241, 245, 249);
            this.Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

            Label titleLbl = new Label();
            titleLbl.UseMnemonic = false;
            titleLbl.Text = "⚡ VisionDiff 峡谷 & 海斗同步助手";
            titleLbl.Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Bold);
            titleLbl.ForeColor = Color.FromArgb(45, 212, 191);
            titleLbl.Location = new Point(18, 14);
            titleLbl.AutoSize = true;
            this.Controls.Add(titleLbl);

            Label subLbl = new Label();
            subLbl.Text = serverStarted
                ? "本地安全桥已就绪 (127.0.0.1:" + BridgeCore.ListenPort + ") · 零内存读取 · 仅读官方 LCU 与 Replays"
                : "提示：端口 " + BridgeCore.ListenPort + " 已有另一个小助手在运行";
            subLbl.ForeColor = Color.FromArgb(148, 163, 184);
            subLbl.Location = new Point(20, 42);
            subLbl.AutoSize = true;
            this.Controls.Add(subLbl);

            _statusBadge = new Label();
            _statusBadge.Location = new Point(20, 70);
            _statusBadge.Size = new Size(440, 26);
            _statusBadge.ForeColor = Color.FromArgb(253, 224, 71);
            this.Controls.Add(_statusBadge);

            _adminBtn = new Button();
            _adminBtn.Text = "🛡 一键管理员授权读取国服客户端";
            _adminBtn.Location = new Point(455, 65);
            _adminBtn.Size = new Size(190, 30);
            _adminBtn.FlatStyle = FlatStyle.Flat;
            _adminBtn.BackColor = Color.FromArgb(127, 29, 29);
            _adminBtn.ForeColor = Color.White;
            _adminBtn.Visible = false;
            _adminBtn.Click += delegate { RelaunchAsAdmin(); };
            this.Controls.Add(_adminBtn);

            _matchList = new ListBox();
            _matchList.Location = new Point(20, 104);
            _matchList.Size = new Size(625, 245);
            _matchList.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            _matchList.BackColor = Color.FromArgb(15, 23, 42);
            _matchList.ForeColor = Color.FromArgb(241, 245, 249);
            _matchList.BorderStyle = BorderStyle.FixedSingle;
            _matchList.Font = new Font("Microsoft YaHei UI", 9.5f);
            _matchList.DoubleClick += delegate { OpenSelectedInBrowser(); };
            this.Controls.Add(_matchList);

            _autoOpenChk = new CheckBox();
            _autoOpenChk.Text = "打完新对局后自动弹出 VisionDiff 网页鉴定卡与 AI 复盘";
            _autoOpenChk.Checked = true;
            _autoOpenChk.AutoSize = true;
            _autoOpenChk.Location = new Point(20, 360);
            _autoOpenChk.Anchor = AnchorStyles.Bottom | AnchorStyles.Left;
            _autoOpenChk.ForeColor = Color.FromArgb(203, 213, 225);
            this.Controls.Add(_autoOpenChk);

            _refreshBtn = new Button();
            _refreshBtn.Text = "🔄 刷新对局";
            _refreshBtn.Location = new Point(20, 392);
            _refreshBtn.Size = new Size(112, 38);
            _refreshBtn.Anchor = AnchorStyles.Bottom | AnchorStyles.Left;
            _refreshBtn.FlatStyle = FlatStyle.Flat;
            _refreshBtn.BackColor = Color.FromArgb(30, 41, 59);
            _refreshBtn.ForeColor = Color.White;
            _refreshBtn.Click += delegate { ReloadUiList(false); };
            this.Controls.Add(_refreshBtn);

            _folderBtn = new Button();
            _folderBtn.Text = "📂 选录像夹";
            _folderBtn.Location = new Point(138, 392);
            _folderBtn.Size = new Size(132, 38);
            _folderBtn.Anchor = AnchorStyles.Bottom | AnchorStyles.Left;
            _folderBtn.FlatStyle = FlatStyle.Flat;
            _folderBtn.BackColor = Color.FromArgb(30, 41, 59);
            _folderBtn.ForeColor = Color.White;
            _folderBtn.Click += delegate { PickReplayFolder(); };
            this.Controls.Add(_folderBtn);

            _openWebBtn = new Button();
            _openWebBtn.Text = "🚀 送到 VisionDiff 网页复盘 / 投稿";
            _openWebBtn.Location = new Point(278, 392);
            _openWebBtn.Size = new Size(367, 38);
            _openWebBtn.Anchor = AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            _openWebBtn.FlatStyle = FlatStyle.Flat;
            _openWebBtn.Font = new Font("Microsoft YaHei UI", 9.8f, FontStyle.Bold);
            _openWebBtn.BackColor = Color.FromArgb(13, 148, 136);
            _openWebBtn.ForeColor = Color.White;
            _openWebBtn.Click += delegate { OpenSelectedInBrowser(); };
            this.Controls.Add(_openWebBtn);

            ReloadUiList(true);

            _pollTimer = new System.Windows.Forms.Timer();
            _pollTimer.Interval = 9000;
            _pollTimer.Tick += delegate { ReloadUiList(false); };
            _pollTimer.Start();
        }

        private void ReloadUiList(bool isInitial)
        {
            BridgeCore.RefreshMatches();

            if (BridgeCore.ActiveCreds != null)
            {
                _statusBadge.Text = "🟢 已连接英雄联盟客户端：" +
                    (string.IsNullOrEmpty(BridgeCore.SummonerName) ? "在线" : BridgeCore.SummonerName) +
                    "（含完整走位+插眼时间线）";
                _statusBadge.ForeColor = Color.FromArgb(74, 222, 128);
                _adminBtn.Visible = false;
            }
            else if (BridgeCore.LcuNeedsAdmin)
            {
                _statusBadge.Text = "🟡 检测到国服客户端正在以管理员运行，点右侧提权即可抓完整时间线";
                _statusBadge.ForeColor = Color.FromArgb(253, 224, 71);
                _adminBtn.Visible = true;
            }
            else
            {
                _statusBadge.Text = "📂 客户端未启动 · 已自动加载本机 Replays 录像目录";
                _statusBadge.ForeColor = Color.FromArgb(148, 163, 184);
                _adminBtn.Visible = false;
            }

            string prevId = null;
            MatchEntry sel = _matchList.SelectedItem as MatchEntry;
            if (sel != null) prevId = sel.Id;

            _matchList.BeginUpdate();
            _matchList.Items.Clear();
            List<MatchEntry> snap;
            lock (BridgeCore.SyncRoot)
            {
                snap = new List<MatchEntry>(BridgeCore.CachedMatches);
            }
            int restoreIdx = 0;
            for (int i = 0; i < snap.Count; i++)
            {
                _matchList.Items.Add(snap[i]);
                if (prevId != null && snap[i].Id == prevId) restoreIdx = i;
            }
            if (_matchList.Items.Count > 0)
            {
                _matchList.SelectedIndex = restoreIdx;
            }
            _matchList.EndUpdate();

            if (snap.Count > 0)
            {
                string topId = snap[0].Id;
                if (isInitial)
                {
                    _lastAutoOpenedTopId = topId;
                }
                else if (_autoOpenChk.Checked && _lastAutoOpenedTopId != null && topId != _lastAutoOpenedTopId)
                {
                    _lastAutoOpenedTopId = topId;
                    LaunchBrowserWithMatch(topId);
                }
            }
        }

        private void OpenSelectedInBrowser()
        {
            MatchEntry sel = _matchList.SelectedItem as MatchEntry;
            string id = sel != null ? sel.Id : "latest";
            LaunchBrowserWithMatch(id);
        }

        private void LaunchBrowserWithMatch(string matchId)
        {
            string sep = BridgeCore.WebBaseUrl.Contains("?") ? "&" : "?";
            string url = BridgeCore.WebBaseUrl + sep + "helperSync=" + Uri.EscapeDataString(matchId) +
                "&helperPort=" + BridgeCore.ListenPort;
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }

        private void PickReplayFolder()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择英雄联盟 Replays 录像文件夹 (含 .rofl 文件)";
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dlg.SelectedPath))
                {
                    BridgeCore.ExtraReplayDirs.Insert(0, dlg.SelectedPath);
                    ReloadUiList(false);
                }
            }
        }

        private void RelaunchAsAdmin()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Application.ExecutablePath;
                psi.Verb = "runas";
                psi.UseShellExecute = true;
                Process.Start(psi);
                Application.Exit();
            }
            catch { }
        }
    }

    public static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        public static void Main(string[] args)
        {
            bool headless = false;
            string selfShotPath = null;
            string envUrl = Environment.GetEnvironmentVariable("VISIONDIFF_WEB_URL");
            if (!string.IsNullOrEmpty(envUrl)) BridgeCore.WebBaseUrl = envUrl;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--headless") headless = true;
                else if (args[i] == "--port" && i + 1 < args.Length)
                {
                    int p;
                    if (int.TryParse(args[++i], out p)) BridgeCore.ListenPort = p;
                }
                else if (args[i] == "--web-url" && i + 1 < args.Length)
                {
                    BridgeCore.WebBaseUrl = args[++i];
                }
                else if (args[i] == "--replays-dir" && i + 1 < args.Length)
                {
                    BridgeCore.ExtraReplayDirs.Insert(0, args[++i]);
                }
                else if (args[i] == "--self-shot" && i + 1 < args.Length)
                {
                    selfShotPath = args[++i];
                }
            }

            BridgeCore.InitTls();
            LocalLoopbackServer srv = new LocalLoopbackServer();
            bool started = srv.Start(BridgeCore.ListenPort);

            if (headless)
            {
                BridgeCore.RefreshMatches();
                ManualResetEvent waitForever = new ManualResetEvent(false);
                waitForever.WaitOne();
                return;
            }

            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            MainForm form = new MainForm(started);

            if (!string.IsNullOrEmpty(selfShotPath))
            {
                form.Show();
                Application.DoEvents();
                using (Bitmap bmp = new Bitmap(form.Width, form.Height))
                {
                    form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height));
                    bmp.Save(selfShotPath, System.Drawing.Imaging.ImageFormat.Png);
                }
                form.Close();
                srv.Stop();
                return;
            }

            Application.Run(form);
            srv.Stop();
        }
    }
}
