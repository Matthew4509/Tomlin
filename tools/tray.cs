// TOMLIN.exe (Smart Manager.exe in an install made before the TOMLIN name): the installed app's own program (2.0.34).
// The installer (tools/install.ts) builds it on the PC with
// the C# compiler that comes with Windows (.NET Framework 4), so nothing is downloaded and nothing needs signing. It
// sits in the install folder beside current.txt, which names the copy to run (tomlin-<version>), and:
//  - starts that copy's TOMLIN with no console window (the bundled Node.js, else the one on the PATH), inside a
//    Windows job object, so closing this program also ends TOMLIN and every model runner it started;
//  - opens TOMLIN in its own window (Microsoft Edge app mode; the default browser when there is no Edge);
//  - shows an icon by the clock: double-click opens the window; the menu opens it, starts it again, opens the folder,
//    repairs the install (tools/install.ts repair, in a window), quits; a message saying it did not start repairs it
//    when clicked;
//  - finds TOMLIN already answering on its port (started from a folder with Start TOMLIN.cmd): opens that one
//    and ends, instead of starting a second copy that would stop at once;
//  - starts it again when it ends with 75 (an import or a restore), and starts the newer copy named in next-copy.txt
//    when it ends with 76 (an update pushed from a linked PC), writing current.txt so the next start runs it too;
//  - starts it again when it ends by itself with a fault after running a minute or more (at most 3 times in a row
//    with no hour of clean running between; never after Task Manager or a command ended it, nor while Windows signs
//    out or shuts down; each said in TOMLIN's log), so a crash does not leave a PC that serves others stopped;
//  - "--quiet": no window at the start (Start with Windows); "--uninstall": runs the uninstaller in a window;
//    "--repair": runs Repair install in a window.
// Written for the old C# 5 compiler (no string interpolation). Only the job object needs Windows calls.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// The name Windows shows for the program (Task Manager, notifications): the file keeps its old name (installs depend on it).
[assembly: AssemblyTitle("TOMLIN")]
[assembly: AssemblyProduct("TOMLIN")]
[assembly: AssemblyDescription("TOMLIN")]

static class TomlinTray
{
    static string installDir;
    static string copyDir;
    static int port = 8740;
    static Process child;
    static bool quitting;
    /** How many times in a row the server was started again after a fault (AutoRestart): back to 0 after an hour's clean run. */
    static int faultRestarts;
    /** The most restarts in a row: after that it stays stopped and says so. */
    const int MostRestarts = 3;
    /** When Windows last asked to sign out, restart or shut down (an end then is not a fault to start again from). */
    static DateTime sessionEndingAt = DateTime.MinValue;
    /** When the server now running was started (one that ends within a minute never started properly: not started again). */
    static DateTime childStarted;
    /** The copy that ran before an update pushed from a linked PC, until the new one has answered once (null after). */
    static string previousDir;
    static NotifyIcon icon;
    static Form host;
    static readonly Queue<string> lastLines = new Queue<string>();
    static IntPtr job = IntPtr.Zero;

    [STAThread]
    static int Main(string[] args)
    {
        installDir = Path.GetDirectoryName(Application.ExecutablePath);
        bool quiet = Array.IndexOf(args, "--quiet") >= 0;
        int p;
        if (int.TryParse(Environment.GetEnvironmentVariable("TOMLIN_PORT"), out p) && p > 0) port = p;

        copyDir = CurrentCopy();
        if (copyDir == null)
        {
            // A copy beside it can still repair the install (src/repair.ts): it points current.txt at a whole copy.
            copyDir = AnyCopy();
            if (copyDir == null)
            {
                MessageBox.Show("TOMLIN is not installed properly: current.txt in " + installDir + " does not name a copy, and no copy was found beside it. " + SetupAgain, "TOMLIN", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            if (MessageBox.Show("TOMLIN is not installed properly: current.txt in " + installDir + " does not name a copy to run.\r\n\r\nRepair the install now? A window shows each step.", "TOMLIN", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes) RunRepair();
            return 1;
        }
        if (Array.IndexOf(args, "--uninstall") >= 0) return Uninstall();
        if (Array.IndexOf(args, "--repair") >= 0) { RunRepair(); return 0; }

        // One at a time: started again while it runs, it only opens the window.
        bool first;
        // The name stays as it was, so a program built before the TOMLIN name and this one never run at once.
        Mutex one = new Mutex(true, "Local\\SmartManagerTray", out first);
        if (!first)
        {
            if (!quiet) OpenWindow();
            return 0;
        }

        Application.EnableVisualStyles();
        host = new Form();
        host.ShowInTaskbar = false;
        host.WindowState = FormWindowState.Minimized;
        host.Load += delegate { host.Visible = false; };
        IntPtr unused = host.Handle;

        icon = new NotifyIcon();
        try { icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { icon.Icon = SystemIcons.Application; }
        icon.Text = "TOMLIN";
        ContextMenu menu = new ContextMenu();
        menu.MenuItems.Add("Open TOMLIN", delegate { OpenWindow(); });
        menu.MenuItems.Add("Start it again", delegate { Restart(); });
        menu.MenuItems.Add("Open the TOMLIN folder", delegate { OpenFolder(); });
        menu.MenuItems.Add("Repair install", delegate { RunRepair(); });
        menu.MenuItems.Add("-");
        menu.MenuItems.Add("Quit TOMLIN", delegate { Quit(); });
        icon.ContextMenu = menu;
        icon.DoubleClick += delegate { OpenWindow(); };
        // A message that says it did not start: clicking it repairs the install.
        icon.BalloonTipClicked += delegate { if (offerRepair) RunRepair(); };
        icon.Visible = true;

        job = MakeJob();
        openOnStart = !quiet;
        // Already running, started another way (Start TOMLIN.cmd in a folder): that one is opened, nothing is started.
        // Another program on the port is said, and nothing is opened for it.
        string holder = Holder();
        if (holder == "tomlin") AlreadyRunning();
        else if (holder == "other") PortTaken();
        else Start(!quiet);
        Application.ApplicationExit += delegate { if (child != null) { LogLine("TOMLIN was ended because the TOMLIN program by the clock closed."); PlannedStop("because the TOMLIN program by the clock closed"); } Stop(); icon.Visible = false; };
        // Signing out, a restart or a shutdown ends this program and TOMLIN with it: said first, while there is time.
        // SessionEnded, not SessionEnding: Ending only asks whether Windows may end the session (a restart that is then
        // cancelled, or another program that says no, left TOMLIN ended with the icon still there).
        // Asked only: a fault seen in the next minutes is Windows ending it, not one to start again from (AutoRestart).
        Microsoft.Win32.SystemEvents.SessionEnding += delegate { sessionEndingAt = DateTime.Now; };
        Microsoft.Win32.SystemEvents.SessionEnded += delegate (object s, Microsoft.Win32.SessionEndedEventArgs e)
        {
            if (child != null) LogLine("TOMLIN is being ended because Windows is " + (e.Reason == Microsoft.Win32.SessionEndReasons.Logoff ? "signing out." : "shutting down or restarting."));
            if (child != null) PlannedStop("because Windows was " + (e.Reason == Microsoft.Win32.SessionEndReasons.Logoff ? "signing out" : "shutting down or restarting"));
            Stop();
            child = null;
        };
        Application.Run();
        GC.KeepAlive(one);
        return 0;
    }

    /** The copy current.txt names (a folder beside this program), or null. */
    static string CurrentCopy()
    {
        try
        {
            string name = File.ReadAllText(Path.Combine(installDir, "current.txt")).Trim();
            string dir = Path.IsPathRooted(name) ? name : Path.Combine(installDir, name);
            return File.Exists(Path.Combine(dir, "src", "server.ts")) ? dir : null;
        }
        catch { return null; }
    }

    static string NodeExe(string dir)
    {
        string bundled = Path.Combine(dir, "runtime", "node", "node.exe");
        return File.Exists(bundled) ? bundled : "node";
    }

    static void Start(bool openWhenReady)
    {
        lastLines.Clear();
        ProcessStartInfo si = new ProcessStartInfo(NodeExe(copyDir), "src\\server.ts");
        si.WorkingDirectory = copyDir;
        si.UseShellExecute = false;
        si.CreateNoWindow = true;
        si.RedirectStandardOutput = true;
        si.RedirectStandardError = true;
        si.EnvironmentVariables["TOMLIN_LOOP"] = "1";
        si.EnvironmentVariables["TOMLIN_TRAY"] = "1";
        si.EnvironmentVariables.Remove("TOMLIN_OPEN");
        // Gone back from a new copy that never started: this copy points "Start with Windows" at itself again.
        if (failedDir != null) si.EnvironmentVariables["TOMLIN_FAILED"] = failedDir;
        else si.EnvironmentVariables.Remove("TOMLIN_FAILED");
        // A new copy is told where the one before it is: it leaves .started-ok once it is fully up (src/server.ts), and
        // only then is the way back given up. Its holding page answers before that, while it may still fail.
        if (previousDir != null) si.EnvironmentVariables["TOMLIN_PREV"] = previousDir;
        else si.EnvironmentVariables.Remove("TOMLIN_PREV");
        if (previousDir != null) try { File.Delete(Path.Combine(copyDir, ".started-ok")); } catch { }
        failedDir = null;
        Process proc = new Process();
        proc.StartInfo = si;
        proc.EnableRaisingEvents = true;
        proc.OutputDataReceived += delegate (object s, DataReceivedEventArgs e) { Keep(e.Data); };
        proc.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e) { Keep(e.Data); };
        proc.Exited += delegate { host.BeginInvoke((MethodInvoker)delegate { Ended(proc); }); };
        try
        {
            proc.Start();
        }
        catch (Exception ex)
        {
            // An install carries its own Node.js (runtime\node): installing one would not help it.
            Say("TOMLIN could not start: " + ex.Message + ". " + (File.Exists(Path.Combine(copyDir, "runtime", "node", "node.exe")) ? "" : "Install Node.js 22.18 or newer, or ") + "run TOMLIN setup again.", true);
            return;
        }
        if (job != IntPtr.Zero) AssignProcessToJobObject(job, proc.Handle);
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        child = proc;
        childStarted = DateTime.Now;
        icon.Text = "TOMLIN: starting";
        ThreadPool.QueueUserWorkItem(delegate
        {
            // As long as it is starting: the first start of a new version backs the data up first, which can take
            // minutes on a full home folder. Ended meanwhile, Ended() says why.
            bool up = WaitUntilAnswering(proc, delegate
            {
                host.BeginInvoke((MethodInvoker)delegate
                {
                    if (child != proc) return;
                    icon.Text = "TOMLIN: still starting";
                    icon.ShowBalloonTip(8000, "TOMLIN", "Still starting: the first start of a new version backs up your data first. " + (openWhenReady ? "Its window opens when it is ready." : "Double-click this icon to open it once it is ready."), ToolTipIcon.Info);
                });
            });
            // A new copy: waited for here, off the icon's own thread, until it has finished starting.
            bool whole = up && (previousDir == null || StartedWhole(proc));
            host.BeginInvoke((MethodInvoker)delegate
            {
                if (child != proc || !whole) return;
                // The new copy answered and finished starting: the next start (Start with Windows, the Start menu) runs
                // it too, and the one before it is no longer needed to go back to.
                if (previousDir != null) try { WriteCurrent(copyDir); } catch { }
                previousDir = null;
                icon.Text = "TOMLIN";
                if (openWhenReady) OpenWindow();
            });
        });
    }

    static void Keep(string line)
    {
        if (line == null) return;
        lock (lastLines)
        {
            lastLines.Enqueue(line);
            while (lastLines.Count > 40) lastLines.Dequeue();
        }
    }

    /** It ended: 75 starts it again, 76 starts the newer copy named in next-copy.txt, anything else is said. */
    static void Ended(Process proc)
    {
        if (proc != child) return;
        int code = proc.ExitCode;
        child = null;
        if (quitting) { Application.Exit(); return; }
        // Its own reasons (75, 76, 77, 78) are in its log already (src/lastwords.ts); an end it never wrote is said here.
        if (code != 75 && code != 76 && code != 77 && code != 78) LogLine("TOMLIN (process " + proc.Id + ") ended with code " + code + (code == 1 ? "" : " (" + (uint)code + ")") + "; the program by the clock saw it end. Its last lines are in last-run.txt in " + installDir + ".");
        if (code == 75) { Start(false); return; }
        // 77: another TOMLIN runs for this Windows user (src/server/core.ts): that one is opened.
        if (code == 77 && Holder() == "tomlin") { AlreadyRunning(); return; }
        if (code == 76)
        {
            string next = null;
            try
            {
                string file = Path.Combine(copyDir, "next-copy.txt");
                next = File.ReadAllText(file).Trim();
                File.Delete(file);
            }
            catch { }
            if (next != null && File.Exists(Path.Combine(next, "src", "server.ts")))
            {
                previousDir = copyDir;
                copyDir = next;
                // current.txt keeps naming the copy before it until the new one has answered and finished starting
                // (Start), so a kill or a power cut meanwhile starts the copy that worked, not the untried one.
                icon.ShowBalloonTip(5000, "TOMLIN", "TOMLIN was updated: starting the new version.", ToolTipIcon.Info);
                Start(false);
                return;
            }
            // The new copy's folder is gone (a virus scanner can take it): this copy starts again, so TOMLIN is never left
            // down after an update (stable review U3).
            LogLine("TOMLIN was updated, but the new version's folder was not found" + (next == null ? "" : " (" + next + ")") + ": this version starts again.");
            icon.ShowBalloonTip(8000, "TOMLIN", "The new version's folder was not found, so this version is starting again. Update again later.", ToolTipIcon.Warning);
            Start(false);
            return;
        }
        string tail;
        lock (lastLines) tail = string.Join("\r\n", lastLines.ToArray());
        try { File.WriteAllText(Path.Combine(installDir, "last-run.txt"), tail); } catch { }
        // A new copy (pushed from a linked PC) that ended before it ever answered: the copy before it runs again.
        if (previousDir != null && Directory.Exists(previousDir))
        {
            failedDir = copyDir;
            copyDir = previousDir;
            previousDir = null;
            try { WriteCurrent(copyDir); } catch { }
            icon.ShowBalloonTip(8000, "TOMLIN", "The new version did not start (its last lines are in last-run.txt). The version before it is starting again.", ToolTipIcon.Warning);
            Start(false);
            return;
        }
        // Ended by itself with a fault after running a while (Node out of memory, a crash; never 0, a close it chose, and
        // never one that ended within a minute of starting, which would only fail again): started again, at most 3 times
        // in a row, so a PC left running keeps serving its linked PCs. Said in the log each time.
        if (DateTime.Now - childStarted > TimeSpan.FromHours(1)) faultRestarts = 0;
        if (code != 0 && DateTime.Now - childStarted > TimeSpan.FromMinutes(1) && !EndedFromOutside(proc.Id, code) && AutoRestart())
        {
            LogLine("TOMLIN (process " + proc.Id + ") ended by itself (code " + code + "); the program by the clock started it again (" + faultRestarts + " of " + MostRestarts + " in a row). Its last lines are in last-run.txt in " + installDir + ".");
            icon.ShowBalloonTip(8000, "TOMLIN", "TOMLIN ended by itself, so it was started again. Its last lines are in last-run.txt.", ToolTipIcon.Warning);
            Start(false);
            return;
        }
        icon.Text = "TOMLIN: stopped";
        Say("TOMLIN stopped (code " + code + "). Its last lines are in last-run.txt in " + installDir + ". Click here to repair the install, or use \"Start it again\" in this icon's menu.", true);
    }

    /** True when one more start after a fault fits: fewer than 3 in a row (an hour's clean run starts the count again). Counts it. */
    static bool AutoRestart()
    {
        if (faultRestarts >= MostRestarts)
        {
            LogLine("TOMLIN ended with a fault again after being started again " + MostRestarts + " times in a row, so it was left stopped.");
            return false;
        }
        faultRestarts++;
        return true;
    }

    /**
     * Ended on purpose from outside, or by Windows: not a fault to start again from. Windows is signing out or shutting
     * down (asked in the last 5 minutes); or code 1 with TOMLIN's running mark still there (src/lastwords.ts): TOMLIN
     * removes it as it ends with a fault it saw, so code 1 with the mark left is Task Manager or a command (taskkill).
     * Code -1 (4294967295) is the same from Stop-Process or Process.Kill, and is checked the same way.
     * A crash inside Node (out of memory) ends with another code, and is started again.
     */
    static bool EndedFromOutside(int pid, int code)
    {
        if (DateTime.Now - sessionEndingAt < TimeSpan.FromMinutes(5)) return true;
        if (code != 1 && code != -1) return false;
        try
        {
            string data = Environment.GetEnvironmentVariable("TOMLIN_DATA");
            if (string.IsNullOrEmpty(data)) data = Path.Combine(HomeDir(), "data");
            string mark = File.ReadAllText(Path.Combine(data, "logs", "running-now.json"));
            return mark.Contains("\"pid\":" + pid + ",") || mark.Contains("\"pid\":" + pid + "}");
        }
        catch { return false; }
    }

    /** The last message said it did not start: clicking it runs Repair install. */
    static bool offerRepair;
    /** Started without --quiet: the window opens once TOMLIN answers. */
    static bool openOnStart;

    /**
     * TOMLIN already answers on its port, started another way: from a folder (Start TOMLIN.cmd), or by a Start
     * with Windows entry made from one. That one is opened, and this program ends after saying so: two copies on one
     * home are never run, and Repair install (in My PC) makes this program the one that starts it.
     */
    static void AlreadyRunning()
    {
        if (openOnStart) OpenWindow();
        icon.Text = "TOMLIN: already running";
        offerRepair = false;
        icon.ShowBalloonTip(12000, "TOMLIN", "TOMLIN is already running, started another way (Start TOMLIN.cmd in a folder, or an older Start with Windows entry), so that one is used. To make this program start it from now on: open My PC in TOMLIN and press Repair install.", ToolTipIcon.Info);
        System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
        t.Interval = 15000;
        t.Tick += delegate { t.Stop(); Application.Exit(); };
        t.Start();
    }

    /**
     * Who answers on TOMLIN's port now: "tomlin" (any version: its status names its version and panes, or a locked one
     * says 423 locked, as src/installer.ts isTomlinStatus reads it), "other" (another program), or "none".
     */
    static string Holder()
    {
        try
        {
            HttpWebRequest r = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/status");
            r.Timeout = 1500;
            r.ReadWriteTimeout = 1500;
            r.Proxy = null;
            using (HttpWebResponse a = (HttpWebResponse)r.GetResponse()) return IsTomlin(a) ? "tomlin" : "other";
        }
        catch (WebException ex)
        {
            HttpWebResponse a = ex.Response as HttpWebResponse;
            if (a == null) return "none";
            using (a) return IsTomlin(a) ? "tomlin" : "other";
        }
        catch { return "none"; }
    }

    static bool IsTomlin(HttpWebResponse a)
    {
        string text;
        try { using (StreamReader rd = new StreamReader(a.GetResponseStream(), Encoding.UTF8)) text = rd.ReadToEnd(); }
        catch { return false; }
        int code = (int)a.StatusCode;
        if (code == 200) return Regex.IsMatch(text, "\"version\"\\s*:\\s*\"") && Regex.IsMatch(text, "\"panes\"\\s*:\\s*\\{");
        if (code == 423) return Regex.IsMatch(text, "\"locked\"\\s*:\\s*true");
        // TOMLIN's own holding page (src/waitdoor.ts), while it backs up its data on the first start after an update.
        return code == 503 && Regex.IsMatch(text, "\"busy\"\\s*:\\s*\"starting\"[\\s\\S]*TOMLIN is getting ready");
    }

    /** Another program answers on TOMLIN's port: said, and nothing is started or opened. */
    static void PortTaken()
    {
        icon.Text = "TOMLIN: port " + port + " in use";
        Say("Another program uses port " + port + ", so TOMLIN cannot start. Close that program, then press Start it again in this icon's menu.", false);
    }

    /** The newest copy beside this program that can repair the install, or null. */
    static string AnyCopy()
    {
        string best = null;
        DateTime when = DateTime.MinValue;
        try
        {
            foreach (string d in Directory.GetDirectories(installDir, "*-*"))
            {
                string n = Path.GetFileName(d);
                if (!n.StartsWith("tomlin-")) continue;
                if (!File.Exists(Path.Combine(d, "tools\\install.ts")) || !File.Exists(Path.Combine(d, "src\\server.ts"))) continue;
                DateTime t = Directory.GetLastWriteTime(d);
                if (t > when) { when = t; best = d; }
            }
        }
        catch { }
        return best;
    }

    /** Repair install (tools/install.ts repair, src/repair.ts) in a window of its own that shows each step. */
    static void RunRepair()
    {
        string script = Path.Combine(copyDir, "tools\\install.ts");
        if (!File.Exists(script))
        {
            MessageBox.Show("This copy of TOMLIN (" + copyDir + ") has no repair tool. " + SetupAgain, "TOMLIN", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        ProcessStartInfo si = new ProcessStartInfo("cmd.exe", "/c \"\"" + NodeExe(copyDir) + "\" \"" + script + "\" repair & pause\"");
        si.UseShellExecute = true;
        si.WorkingDirectory = copyDir;
        try { Process.Start(si); } catch (Exception ex) { MessageBox.Show("Repair install could not start: " + ex.Message, "TOMLIN"); }
    }

    /** The copy that failed to start, passed to the one started instead (TOMLIN_FAILED), once. */
    static string failedDir;

    /**
     * Names the copy to run in current.txt: its folder name when it sits in the install folder, else its full path.
     * Written beside it and swapped in, so a power cut never leaves current.txt empty.
     */
    static void WriteCurrent(string dir)
    {
        string parent = Path.GetDirectoryName(Path.GetFullPath(dir).TrimEnd('\\'));
        string value = string.Equals(parent, installDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase) ? Path.GetFileName(dir.TrimEnd('\\')) : dir;
        string file = Path.Combine(installDir, "current.txt");
        string tmp = file + ".new";
        File.WriteAllText(tmp, value);
        if (File.Exists(file)) File.Replace(tmp, file, null);
        else File.Move(tmp, file);
    }

    /**
     * A new copy that has answered: true once it leaves .started-ok (fully up), false if it ends first. No time limit: its
     * first start backs the whole home up, which can take longer than any fixed wait, and giving up would leave the way
     * back armed while the new copy runs (its later end would then be taken for a start that failed).
     */
    static bool StartedWhole(Process proc)
    {
        string ok = Path.Combine(copyDir, ".started-ok");
        while (true)
        {
            if (child != proc || proc.HasExited) return false;
            if (File.Exists(ok))
            {
                try { File.Delete(ok); } catch { }
                return true;
            }
            Thread.Sleep(500);
        }
    }

    /** True once the copy answers on its port; false if it ended first. `slow` is called once after 90 seconds. */
    static bool WaitUntilAnswering(Process proc, MethodInvoker slow)
    {
        for (int i = 0; ; i++)
        {
            if (child != proc || proc.HasExited) return false;
            if (i == 180) slow();
            try
            {
                HttpWebRequest r = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/");
                r.Timeout = 1000;
                // Straight to this PC: a proxy set in Windows never sees it.
                r.Proxy = null;
                using (r.GetResponse()) return true;
            }
            catch (WebException ex)
            {
                // Any answer (a locked page says 423) means it is up.
                if (ex.Response != null) return true;
            }
            catch { }
            Thread.Sleep(500);
        }
    }

    static void OpenWindow()
    {
        string url = "http://127.0.0.1:" + port + "/";
        foreach (string root in new string[] { Environment.GetEnvironmentVariable("ProgramFiles(x86)"), Environment.GetEnvironmentVariable("ProgramFiles"), Environment.GetEnvironmentVariable("LOCALAPPDATA") })
        {
            if (string.IsNullOrEmpty(root)) continue;
            string edge = Path.Combine(root, "Microsoft\\Edge\\Application\\msedge.exe");
            if (!File.Exists(edge)) continue;
            try { Process.Start(edge, "--app=" + url + " --window-size=1280,860"); return; } catch { }
        }
        // Edge somewhere else: Windows finds it by name (App Paths); else the default browser.
        try { Process.Start("msedge.exe", "--app=" + url + " --window-size=1280,860"); return; } catch { }
        try { Process.Start(url); } catch { }
    }

    static void OpenFolder()
    {
        try { Process.Start("explorer.exe", "\"" + HomeDir() + "\""); } catch { }
    }

    static string HomeDir()
    {
        // The same folder as src/keep.ts resolveHome: TOMLIN_HOME, else around TOMLIN_DATA, else
        // "TOMLIN" in the user's folder, or "Smart Manager" when only that one holds data (set up before the TOMLIN name).
        string home = Environment.GetEnvironmentVariable("TOMLIN_HOME");
        string data = Environment.GetEnvironmentVariable("TOMLIN_DATA");
        if (string.IsNullOrEmpty(home) && !string.IsNullOrEmpty(data)) home = Path.GetDirectoryName(Path.GetFullPath(data));
        if (string.IsNullOrEmpty(home))
        {
            string user = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            home = Path.Combine(user, "TOMLIN");
            string old = Path.Combine(user, "Smart Manager");
            if (!Directory.Exists(Path.Combine(home, "data")) && Directory.Exists(Path.Combine(old, "data"))) home = old;
        }
        return home;
    }

    /**
     * One line in TOMLIN's own log (src/log.ts: data\logs\<day>.log, "14:02:31 WARN [tray] ..."): why this program
     * ended TOMLIN or saw it end, which TOMLIN cannot write itself when it is ended from outside (src/lastwords.ts).
     */
    static void LogLine(string what)
    {
        try
        {
            string data = Environment.GetEnvironmentVariable("TOMLIN_DATA");
            if (string.IsNullOrEmpty(data)) data = Path.Combine(HomeDir(), "data");
            string dir = Path.Combine(data, "logs");
            if (!Directory.Exists(dir)) return;
            DateTime now = DateTime.Now;
            File.AppendAllText(Path.Combine(dir, now.ToString("yyyy-MM-dd") + ".log"), now.ToString("HH:mm:ss") + " WARN [tray] " + what + "\n");
        }
        catch { }
    }

    /**
     * The reason for a stop this program is about to make, in stop-planned.json in the logs folder (src/lastwords.ts
     * planStop): the next start of TOMLIN then says it ("stopped by Quit TOMLIN in the icon's menu") instead of "ended
     * without saying why" (1 Dec 2026). The reason holds no quotes or backslashes, so it is written as it is.
     */
    static void PlannedStop(string why)
    {
        try
        {
            string data = Environment.GetEnvironmentVariable("TOMLIN_DATA");
            if (string.IsNullOrEmpty(data)) data = Path.Combine(HomeDir(), "data");
            string dir = Path.Combine(data, "logs");
            if (!Directory.Exists(dir)) return;
            long at = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            File.WriteAllText(Path.Combine(dir, "stop-planned.json"), "{\"why\":\"" + why + "\",\"at\":" + at + "}");
        }
        catch { }
    }

    static void Restart()
    {
        if (child == null) { Start(false); return; }
        Process old = child;
        child = null;
        LogLine("TOMLIN was ended to start it again (Start it again in the icon's menu).");
        PlannedStop("to start it again (Start it again in the icon's menu)");
        Kill(old);
        Start(false);
    }

    static void Quit()
    {
        quitting = true;
        if (child == null) { Application.Exit(); return; }
        LogLine("TOMLIN was ended by Quit TOMLIN in the icon's menu.");
        PlannedStop("by Quit TOMLIN in the icon's menu");
        Process gone = child;
        child = null;
        Kill(gone);
        Application.Exit();
    }

    static void Stop()
    {
        if (child != null) Kill(child);
        if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
    }

    /** Ends TOMLIN and what it started (the model runners). */
    static void Kill(Process p)
    {
        try
        {
            Process k = Process.Start(new ProcessStartInfo("taskkill", "/PID " + p.Id + " /T /F") { CreateNoWindow = true, UseShellExecute = false });
            k.WaitForExit(10000);
        }
        catch { }
    }

    /** The way to put an install right that this program cannot: TOMLIN's setup, as it was handed out. */
    const string SetupAgain = "Run TOMLIN setup again: the TOMLIN-Setup file, or Install TOMLIN.cmd in an unzipped TOMLIN.";

    static void Say(string text, bool problem)
    {
        offerRepair = problem;
        icon.ShowBalloonTip(10000, "TOMLIN", text, problem ? ToolTipIcon.Warning : ToolTipIcon.Info);
    }

    static int Uninstall()
    {
        string node = NodeExe(copyDir);
        // The uninstaller asks its questions in a window of its own, and runs from a copy of Node.js outside the install
        // folder, so it can remove the whole folder.
        string temp = Path.Combine(Path.GetTempPath(), "tomlin-uninstall");
        try
        {
            Directory.CreateDirectory(temp);
            if (node != "node") { File.Copy(node, Path.Combine(temp, "node.exe"), true); node = Path.Combine(temp, "node.exe"); }
        }
        catch { }
        string script = Path.Combine(copyDir, "tools", "install.ts");
        ProcessStartInfo si = new ProcessStartInfo("cmd.exe", "/c \"\"" + node + "\" \"" + script + "\" uninstall & pause\"");
        si.UseShellExecute = true;
        si.WorkingDirectory = temp;
        try { Process.Start(si); } catch (Exception ex) { MessageBox.Show(ex.Message, "TOMLIN"); return 1; }
        return 0;
    }

    // ---- The job object: closing this program ends TOMLIN and its model runners with it ----

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters
    {
        public ulong A, B, C, D, E, F;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, uint length);
    [DllImport("kernel32.dll")]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static IntPtr MakeJob()
    {
        IntPtr j = CreateJobObject(IntPtr.Zero, null);
        if (j == IntPtr.Zero) return IntPtr.Zero;
        ExtendedLimits info = new ExtendedLimits();
        info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(j, 9, ref info, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))) { CloseHandle(j); return IntPtr.Zero; }
        return j;
    }
}
