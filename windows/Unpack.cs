// Turns media/iamf.mp4 (video + IAMF audio) into the files the player reads, using FFmpeg.
// Same logic as unpack.py: keep the two in step.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

class Problem : Exception { public Problem(string m) : base(m) { } }

static class Unpack {
  const string Source = "iamf.mp4", Video = "video.mp4", Mobile = "video-mobile.mp4", Ambi = "ambisonic.wav", Head = "headlocked.wav", Stamp = "iamf-unpacked.txt",
    Audio = "audio-mobile.bin", AudioStamp = "audio-mobile.txt";   // compressed audio for phones, and which WAV files it came from
  static string media;
  static string P(string n) { return Path.Combine(media, n); }

  public static void Prepare(string folder) {
    media = folder;
    Guard("Problem with the media folder: ", () => {
      File.Delete(P("part-" + Mobile)); File.Delete(P("part-" + Audio));   // left over from an interrupted start
      Run();
    });
    // An old compressed copy must not be played instead of new WAV files.
    Guard("Problem with the media folder: ", () => { if (File.Exists(P(Audio)) && !AudioIsCurrent()) File.Delete(P(Audio)); });
  }
  public static void PrepareMobile() {
    try { string o; Tool("ffmpeg", "-version", true, out o); Tool("ffprobe", "-version", true, out o); }
    catch (Problem) {
      if (!File.Exists(P(Mobile)) || !File.Exists(P(Audio)))
        Console.WriteLine("  FFmpeg is not installed: phones may load slowly, or fail with videos wider than 4096 pixels.\n");
      return;
    }
    Guard("The copy for phones could not be made: ", MakeAudio);
    Guard("The copy for phones could not be made: ", MakeMobile);
  }
  static void Guard(string what, Action work) {
    try { work(); }
    catch (Problem e) { Console.WriteLine("\n  " + what + e.Message); }
    catch (IOException e) { Console.WriteLine("\n  " + what + e.Message); }
    catch (UnauthorizedAccessException e) { Console.WriteLine("\n  " + what + e.Message); }
  }

  class Mix { public List<int> Ambi; public double AmbiDb; public int Stereo = -1; public double StereoDb; }

  static double Db(Dictionary<string, string> d, string key) {
    string v; if (!d.TryGetValue(key, out v)) return 0;
    string[] p = v.Split('/');
    return double.Parse(p[0], CultureInfo.InvariantCulture) / (p.Length > 1 ? double.Parse(p[1], CultureInfo.InvariantCulture) : 1);
  }
  static string Get(Dictionary<string, string> d, string key) { string v; return d.TryGetValue(key, out v) ? v : "?"; }

  static Mix Parse(string flat) {
    const string comp = "components.component.0.", first = comp + "subcomponents.subcomponent.0.";
    var groups = new SortedDictionary<int, Dictionary<string, string>>();
    foreach (string line in flat.Split('\n')) {
      Match m = Regex.Match(line.Trim(), @"^stream_groups\.stream_group\.(\d+)\.(.+?)=(.*)$"); if (!m.Success) continue;
      int n = int.Parse(m.Groups[1].Value);
      if (!groups.ContainsKey(n)) groups[n] = new Dictionary<string, string>();
      groups[n][m.Groups[2].Value] = m.Groups[3].Value.Trim('"');
    }
    var elements = new SortedDictionary<int, Dictionary<string, string>>(); var mixes = new List<SortedDictionary<int, double>>();
    foreach (var d in groups.Values) {
      if (Get(d, "type") == "IAMF Audio Element") elements[Convert.ToInt32(d["id"], 16)] = d;
      else if (Get(d, "type") == "IAMF Mix Presentation") {
        var mix = new SortedDictionary<int, double>();
        foreach (var kv in d) {
          Match m = Regex.Match(kv.Key, "^" + Regex.Escape(comp) + @"(subcomponents\.subcomponent\.\d+\.)(pieces\.piece\.\d+\.)stream_id$");
          if (m.Success) mix[int.Parse(kv.Value)] = Db(d, comp + m.Groups[1].Value + "default_mix_gain") + Db(d, comp + m.Groups[1].Value + m.Groups[2].Value + "default_mix_gain");
        }
        mixes.Add(mix);
      }
    }
    // FFmpeg mixes up packets when an IAMF substream has the same ID as another track: an audio channel would
    // silently end up inside the video.
    var ids = Regex.Matches(flat, @"^streams\.stream\.\d+\.id=(.*?)\r?$", RegexOptions.Multiline).Cast<Match>().Select(m => m.Groups[1].Value).ToList();
    if (elements.Count > 0 && ids.Count != ids.Distinct().Count())
      throw new Problem("an audio substream has the same ID as another track, and FFmpeg cannot separate them. Export the file with different substream IDs.");
    if (elements.Count == 0) throw new Problem("no IAMF audio found. Is it the output of an IAMF muxer? An old FFmpeg may also not recognise it.");
    Func<int, bool> scene = e => Get(elements[e], comp + "audio_element_type") == "1";
    var use = mixes.FirstOrDefault(m => m.Keys.Any(e => elements.ContainsKey(e) && scene(e))) ?? mixes.FirstOrDefault();
    if (use == null) { use = new SortedDictionary<int, double>(); foreach (int e in elements.Keys) use[e] = 0; }
    var r = new Mix();
    foreach (int e in use.Keys) {
      Dictionary<string, string> d; if (!elements.TryGetValue(e, out d)) continue;
      string layout = Get(d, first + "channel_layout");
      var streams = Enumerable.Range(0, int.Parse(d["nb_streams"])).Select(i => int.Parse(d["streams.stream." + i + ".index"])).ToList();
      if (scene(e)) {
        Match o = Regex.Match(layout, "^ambisonic ([123])$"); int side = o.Success ? int.Parse(o.Groups[1].Value) + 1 : 0;
        if (!o.Success || Get(d, first + "ambisonics_mode") != "0" || streams.Count != side * side)
          throw new Problem("unsupported ambisonic element (" + layout + "). It must be 1st to 3rd order, in mono mode.");
        if (r.Ambi != null) throw new Problem("the mix has more than one ambisonic element.");
        r.Ambi = streams; r.AmbiDb = use[e];
      } else if (Get(d, comp + "nb_layers") == "1" && (layout == "stereo" || layout == "binaural") && streams.Count == 1) {
        if (r.Stereo >= 0) throw new Problem("the mix has more than one stereo element.");
        r.Stereo = streams[0]; r.StereoDb = use[e];
      } else throw new Problem("unsupported audio element (" + layout + "). Only ambisonics plus an optional stereo element can be played.");
    }
    if (r.Ambi == null) throw new Problem("the mix has no ambisonic element.");
    return r;
  }

  static string Vol(double db) { return db == 0 ? "" : ",volume=" + db.ToString("F4", CultureInfo.InvariantCulture) + "dB"; }
  static string Filter(Mix m) {
    string f = string.Concat(m.Ambi.Select(i => "[0:" + i + "]")) + "amerge=inputs=" + m.Ambi.Count + Vol(m.AmbiDb) + "[ambi]";
    return m.Stereo < 0 ? f : f + ";[0:" + m.Stereo + "]anull" + Vol(m.StereoDb) + "[head]";
  }

  static string Fingerprint(string path) {
    using (var h = SHA256.Create()) using (var f = File.OpenRead(path)) using (var all = new MemoryStream()) {
      byte[] size = Encoding.ASCII.GetBytes(f.Length.ToString(CultureInfo.InvariantCulture)); all.Write(size, 0, size.Length);
      foreach (long at in new long[] { 0, Math.Max(0, f.Length - (1 << 20)) }) {
        f.Seek(at, SeekOrigin.Begin); byte[] b = new byte[1 << 20]; int have = 0, n;
        while (have < b.Length && (n = f.Read(b, have, b.Length - have)) > 0) have += n;
        all.Write(b, 0, have);
      }
      return BitConverter.ToString(h.ComputeHash(all.ToArray())).Replace("-", "").ToLowerInvariant();
    }
  }

  // Files we made ("made"), and those among them that nobody has replaced ("ours").
  static string ReadStamp(HashSet<string> made, HashSet<string> ours) {
    string source = null; if (!File.Exists(P(Stamp))) return null;
    foreach (string line in File.ReadAllLines(P(Stamp))) {
      string[] p = line.Trim().Split(' '); if (p.Length != 2) continue;
      if (p[0] == "source") source = p[1];
      else if (new[] { Video, Mobile, Ambi, Head }.Contains(p[0])) {
        made.Add(p[0]);
        if (File.Exists(P(p[0])) && new FileInfo(P(p[0])).Length.ToString(CultureInfo.InvariantCulture) == p[1]) ours.Add(p[0]);
      }
    }
    return source;
  }

  static string Date(string n) { return new DateTimeOffset(File.GetLastWriteTimeUtc(P(n))).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture); }
  // Modification time of the unpacked iamf.mp4. Null if an older version of the player wrote the file.
  static string ReadDate() {
    if (!File.Exists(P(Stamp))) return null;
    string l = File.ReadAllLines(P(Stamp)).FirstOrDefault(x => x.StartsWith("date ")); return l == null ? null : l.Substring(5).Trim();
  }

  // Runs in the media folder with plain file names, so nothing in the arguments needs quoting.
  static int Tool(string name, string args, bool capture, out string output, bool background = false) {
    var i = new ProcessStartInfo(name, args) { UseShellExecute = false, WorkingDirectory = media, RedirectStandardOutput = capture };
    if (capture) i.StandardOutputEncoding = Encoding.UTF8;
    try { using (Process p = Process.Start(i)) { if (background) try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { } output = capture ? p.StandardOutput.ReadToEnd() : ""; p.WaitForExit(); return p.ExitCode; } }
    catch (System.ComponentModel.Win32Exception) {
      throw new Problem("FFmpeg is needed to unpack iamf.mp4. Install it with:\n    winget install Gyan.FFmpeg\n" +
        "  or put ffmpeg.exe and ffprobe.exe next to start-windows.exe. Then start the player again.");
    }
  }
  static void FFmpeg(string args, bool background = false) {
    string o; if (Tool("ffmpeg", "-v error " + (background ? "" : "-stats ") + "-nostdin -y " + args, false, out o, background) != 0) throw new Problem("FFmpeg failed: see the message above.");
  }

  static void Run() {
    if (!File.Exists(P(Source))) return;
    var made = new HashSet<string>(); var ours = new HashSet<string>(); string source = ReadStamp(made, ours);
    var theirs = new[] { Video, Ambi, Head }.Where(n => File.Exists(P(n)) && !ours.Contains(n)).ToArray();
    if (theirs.Length > 0) {
      Console.WriteLine("\n  media/" + Source + " was not unpacked, because " + string.Join(", ", theirs) + " would be overwritten.\n" +
        "  The player uses those files. To use the IAMF file instead, move them out of the media folder."); return;
    }
    string mark = Fingerprint(P(Source));
    // The fingerprint only covers the two ends of the file: a new mix can have the same size and the same ends, but not the same date.
    string date = Date(Source), known = ReadDate();
    if (mark == source && made.All(n => n == Mobile || ours.Contains(n)) && (known == null || known == date)) return;
    Console.WriteLine("\n  Unpacking media/" + Source + " (only the first time)...");
    string flat; if (Tool("ffprobe", "-v error -show_streams -show_stream_groups -of flat " + Source, true, out flat) != 0) throw new Problem("FFmpeg cannot read the file.");
    Mix mix = Parse(flat); bool head = mix.Stereo >= 0;
    long free; try { free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(media))).AvailableFreeSpace; } catch (Exception) { free = long.MaxValue; }  // e.g. network folders
    if (free < new FileInfo(P(Source)).Length * 1.1) throw new Problem("not enough free disk space.");
    var names = new List<string> { Video, Ambi }; if (head) names.Add(Head);
    const string wav = " -c:a pcm_s24le -rf64 auto part-";
    try {
      FFmpeg("-i " + Source + " -filter_complex " + Filter(mix) + " -map 0:v:0 -c:v copy -movflags +faststart -write_tmcd 0 part-" + Video +
        " -map [ambi]" + wav + Ambi + (head ? " -map [head]" + wav + Head : ""));
      foreach (string n in ours) File.Delete(P(n));
      File.WriteAllText(P(Stamp), "source " + mark + "\ndate " + date + "\n" + string.Concat(names.Select(n => n + " " + new FileInfo(P("part-" + n)).Length + "\n")));
      foreach (string n in names) File.Move(P("part-" + n), P(n));
    } finally { foreach (string n in names) File.Delete(P("part-" + n)); }
    Console.WriteLine("  Done: " + mix.Ambi.Count + " ambisonic channels" + (head ? " + head-locked stereo." : "."));
  }

  static int Probe(string name, string stream, string entry) {
    string o; int v; Tool("ffprobe", "-v error -select_streams " + stream + " -show_entries stream=" + entry + " -of default=nk=1:nw=1 " + name, true, out o);
    return int.TryParse(o.Trim().Split('\n')[0].Trim(), out v) ? v : 0;
  }

  // Identifies the current WAV files, so that a new export is noticed.
  static string AudioSource() {
    return string.Join(" ", new[] { Ambi, Head }.Where(n => File.Exists(P(n))).Select(n => n + ":" + new FileInfo(P(n)).Length + ":" + Date(n)));
  }
  static string AudioHash() {
    using (var h = SHA256.Create()) {
      byte[] b = new byte[1 << 20]; int n;
      foreach (string name in new[] { Ambi, Head }) if (File.Exists(P(name)))
        using (var f = File.OpenRead(P(name))) while ((n = f.Read(b, 0, b.Length)) > 0) h.TransformBlock(b, 0, n, null, 0);
      h.TransformFinalBlock(b, 0, 0); return BitConverter.ToString(h.Hash).Replace("-", "").ToLowerInvariant();
    }
  }
  static string Sizes(string source) { return string.Join(" ", source.Split(' ').Select(x => x.Substring(0, Math.Max(0, x.LastIndexOf(':'))))); }
  // Dates change when the folder is zipped or copied: if only they differ, the content decides.
  static bool AudioIsCurrent() {
    if (!File.Exists(P(Audio)) || !File.Exists(P(AudioStamp))) return false;
    string[] old = File.ReadAllLines(P(AudioStamp)); if (old.Length == 0) return false;
    string now = AudioSource(); bool same = old[0].Trim() == now;
    if (same && old.Length > 1) return true;
    if (!same && (old.Length < 2 || Sizes(old[0].Trim()) != Sizes(now))) return false;
    string hash = AudioHash(); if (!same && old[1].Trim() != hash) return false;
    try { File.WriteAllText(P(AudioStamp), now + "\n" + hash + "\n"); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    return true;
  }

  // Opus copy for phones: see make_audio in unpack.py for the format.
  static void MakeAudio() {
    if (!File.Exists(P(Ambi)) || AudioIsCurrent()) return;
    int n = Probe(Ambi, "a:0", "channels"); if (n != 4 && n != 9 && n != 16) return;
    Console.WriteLine("  Preparing a compressed copy of the audio for phones...\n");
    string source = AudioSource(), hash = AudioHash(), part = "part-" + Audio; bool head = File.Exists(P(Head));
    string f = "[0:a]channelmap=map=" + string.Join("|", Enumerable.Range(0, n)) + ":channel_layout=0x" + ((1 << n) - 1).ToString("x") +
      (head ? "[a];[1:a]apad[h];[a][h]amerge=inputs=2,aresample=48000[o]" : ",aresample=48000[o]");
    try {
      FFmpeg("-i " + Ambi + (head ? " -i " + Head : "") + " -filter_complex " + f + " -map [o] -c:a libopus -mapping_family 255 -b:a " + 96000 * (n + (head ? 2 : 0)) +
        " -vbr off -frame_duration 20 -application audio -f data " + part, true);
      File.Delete(P(Audio)); File.Move(P(part), P(Audio)); File.WriteAllText(P(AudioStamp), source + "\n" + hash + "\n");
    } finally { File.Delete(P(part)); }
  }

  // Phones cannot play videos wider than 4096 pixels: makes a smaller copy if it is needed and missing.
  // The page looks for the "part-" name to know that the copy is on its way.
  static void MakeMobile() {
    if (File.Exists(P(Mobile)) || !File.Exists(P(Video))) return;
    if (Probe(Video, "v:0", "width") <= 4096) return;
    Console.WriteLine("  Preparing media/" + Mobile + ", a lighter copy for phones. It can take several minutes.\n  You can already watch on this computer...\n");
    string part = "part-" + Mobile;
    try {
      // H.265 first: at about 4 Mbps it looks like H.264 at 14, and 2.4 GHz Wi-Fi can carry it. H.264 is for FFmpeg builds without x265.
      string before = "-i " + Video + " -map 0:v:0 -an -vf scale=w=min(4096\\,iw):h=min(2048\\,ih),format=yuv420p -c:v ", after = " -g 50 -write_tmcd 0 -movflags +faststart " + part;
      try { FFmpeg(before + "libx265 -preset medium -x265-params log-level=error -b:v 3500k -maxrate 4500k -bufsize 9M -tag:v hvc1" + after, true); }
      catch (Problem) { FFmpeg(before + "libx264 -preset fast -crf 21 -maxrate 15M -bufsize 30M" + after, true); }
      var ours = new HashSet<string>(); ReadStamp(new HashSet<string>(), ours);
      if (ours.Contains(Video)) File.AppendAllText(P(Stamp), Mobile + " " + new FileInfo(P(part)).Length + "\n");
      File.Move(P(part), P(Mobile));
      Console.WriteLine("  The copy for phones is ready.\n");
    } finally { File.Delete(P(part)); }
  }
}
