using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace SwgWin32
{
    static class Setup
    {
#if SWG_X64
        const string PlatformName = "Win64";
#else
        const string PlatformName = "Win32";
#endif
        static readonly string[] Payload = { "SwgClient_r.exe", "gl05_r.dll", "gl06_r.dll", "gl07_r.dll", "DllExport.dll" };
        static readonly HashSet<string> Assets = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            ".cfg", ".iff", ".tre", ".toc", ".bik", ".inc", ".ui", ".dds", ".stf", ".msh", ".sht", ".ini"
        };
        static readonly HashSet<string> Ignore = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            ".exe", ".dll", ".pdb", ".sys", ".bat", ".cmd", ".ps1", ".vbs", ".lnk", ".com", ".msi",
            ".scr", ".log", ".dmp", ".mdmp", ".enabled", ".asi", ".ocx"
        };
        static readonly HashSet<string> SkipDirectories = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            ".git", "miles", "mozilla", "swgtcg", "screenshots", "logs", "crashdumps", "cache"
        };
        static Stream Resource(string name)
        {
            return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        }
        static string Text(string name)
        {
            using (var reader = new StreamReader(Resource(name))) return reader.ReadToEnd();
        }
        static string Hash(string file)
        {
            using (var reader = File.OpenRead(file))
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(reader)).Replace("-", "").ToLowerInvariant();
        }
        static bool IsLink(string path)
        {
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        }
        static string Folder(string path)
        {
            return Path.GetFullPath(path).TrimEnd('\\') + "\\";
        }
        static IEnumerable<string> Files(string path, bool root)
        {
            foreach (string file in Directory.EnumerateFiles(path))
            {
                string ext = Path.GetExtension(file);
                string name = Path.GetFileName(file);
                if (IsLink(file) || Ignore.Contains(ext)) continue;
                if (root && !Assets.Contains(ext) && !name.Equals("version.txt", StringComparison.OrdinalIgnoreCase)) continue;
                yield return file;
            }
            foreach (string dir in Directory.EnumerateDirectories(path))
            {
                if (IsLink(dir) || SkipDirectories.Contains(Path.GetFileName(dir))) continue;
                foreach (string file in Files(dir, false)) yield return file;
            }
        }
        internal static void Install(string from, string to, Action<int> progress)
        {
            if (String.IsNullOrWhiteSpace(to) || !Path.IsPathRooted(to) || Path.GetPathRoot(to).Length < 3)
                throw new IOException("Choose a new folder with a full drive path.");
            string source = Folder(from), target = Folder(to);
            if (source.StartsWith(@"\\") || target.StartsWith(@"\\"))
                throw new IOException("Use local game and destination folders.");
            for (DirectoryInfo p = new DirectoryInfo(source); p != null; p = p.Parent)
                if (IsLink(p.FullName)) throw new IOException("Choose the original game folder without directory links.");
            if (!File.Exists(Path.Combine(source,"SwgClient_r.exe")) || !File.Exists(Path.Combine(source,"client.cfg")) ||
                Directory.GetFiles(source,"*.tre").Length == 0 || Directory.GetFiles(source,"*.toc").Length == 0)
                throw new IOException("Select a complete working SWG client with its configuration, TRE and TOC files.");
            if (Directory.Exists(target) || File.Exists(target.TrimEnd('\\')) ||
                target.StartsWith(source, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Choose a new folder outside the original client. Existing folders cannot be overwritten.");
            DirectoryInfo parent = Directory.GetParent(target.TrimEnd('\\'));
            if (parent == null || !parent.Exists) throw new IOException("Select an existing parent folder.");
            for (DirectoryInfo p = parent; p != null; p = p.Parent)
                if (IsLink(p.FullName)) throw new IOException("Select a destination without directory links.");
            string temp = Path.Combine(parent.FullName, ".swg-install-" + Guid.NewGuid().ToString("N"));
            var files = new List<string>(Files(source, true));
            long total = 0, done = 0;
            foreach (string file in files) total += new FileInfo(file).Length;
            var drive = new DriveInfo(Path.GetPathRoot(target));
            if (drive.AvailableFreeSpace < total + 128L*1024*1024)
                throw new IOException("Insufficient free space for a complete copy of this client.");
            Directory.CreateDirectory(temp);
            try
            {
                int last = -1;
                foreach (string file in files)
                {
                    string dest = Path.Combine(temp, file.Substring(source.Length));
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    File.Copy(file, dest, false);
                    long size = new FileInfo(file).Length;
                    if (new FileInfo(dest).Length != size) throw new IOException("Incomplete copy of " + file);
                    done += size;
                    int percent = (int)(done * 95 / Math.Max(total, 1));
                    if (percent != last) { progress(percent); last = percent; }
                }
                string manifest = Text("SHA256SUMS.txt");
                foreach (string file in Payload)
                {
                    string output = Path.Combine(temp, file);
                    using (var input = Resource(file))
                    using (var write = new FileStream(output, FileMode.CreateNew, FileAccess.Write))
                        input.CopyTo(write);
                    if (!manifest.Contains(Hash(output) + "  " + file + "\n"))
                        throw new IOException("Verification failed for " + file);
                }
                foreach (string file in new [] { "SHA256SUMS.txt", "BUILD.txt", "READ-ME.txt", "THIRD-PARTY.txt" })
                    File.WriteAllText(Path.Combine(temp, file), Text(file));
                if (!File.Exists(Path.Combine(temp,"client.cfg")) ||
                    Directory.GetFiles(temp,"*.tre").Length == 0 || Directory.GetFiles(temp,"*.toc").Length == 0)
                    throw new IOException("Required files were skipped. Check for linked files in the source.");
                Directory.Move(temp, target.TrimEnd('\\'));
                progress(100);
            }
            catch (Exception ex)
            {
                throw new IOException(ex.Message + "\n\nThe source is unchanged. Incomplete files may remain in " + temp, ex);
            }
        }

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length != 0)
            {
                if (args.Length != 3 || args[0] != "--copy") return 2;
                try { Install(args[1], args[2], delegate(int n) {}); return 0; }
                catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
            }
            Application.EnableVisualStyles();
            var form = new Form { Text="SWG  |  " + PlatformName + " QA  " + Text("BUILD.txt").Substring(0,9), ClientSize=new Size(640,340),
                StartPosition=FormStartPosition.CenterScreen, FormBorderStyle=FormBorderStyle.FixedDialog,
                MaximizeBox=false, Font=new Font("Segoe UI",10), AutoScaleMode=AutoScaleMode.Dpi };
            var title = new Label { Text="Install a separate SWG test client", Left=22, Top=15,
                Font=new Font("Segoe UI",16,FontStyle.Bold), Width=595, Height=40 };
            var intro = new Label { Text="Close the game first. Setup copies game data, profiles and settings to a new folder. Your working client stays untouched.", Left=24, Top=60, Width=590, Height=52 };
            var source = new TextBox { Left=24, Top=122, Width=458, ReadOnly=true };
            var target = new TextBox { Left=24, Top=174, Width=458 };
            var select = new Button { Text="Select client", Left=495, Top=119, Width=120, Height=31 };
            var choose = new Button { Text="Install under", Left=495, Top=171, Width=120, Height=31 };
            var bar = new ProgressBar { Left=24, Width=591, Height=15, Top=226 };
            var status = new Label { Text="Select SwgClient_r.exe in a working game folder.", Left=24, Top=265, Width=445, Height=61 };
            var install = new Button { Text="Install copy", Left=495, Top=263, Width=120, Height=39, Enabled=false };
            form.Controls.AddRange(new Control[] {title,intro,source,target,select,choose,bar,status,install});
            string folder = "SWG Native " + PlatformName + " " + Text("BUILD.txt").Substring(0,9);
            select.Click += delegate {
                using (var pick = new OpenFileDialog { Filter="SWG client|SwgClient_r.exe",Title="Select the working client" })
                    if (pick.ShowDialog() == DialogResult.OK)
                    {
                        source.Text = Path.GetDirectoryName(pick.FileName);
                        if (target.Text == "") target.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),folder);
                        status.Text = "Confirm the new folder on the second line. Allow space for another copy of the game.";
                        install.Enabled = true;
                    }
            };
            choose.Click += delegate {
                using (var pick = new FolderBrowserDialog { Description="Choose the parent of the new game folder" })
                    if (pick.ShowDialog() == DialogResult.OK) target.Text = Path.Combine(pick.SelectedPath,folder);
            };
            bool busy = false;
            form.FormClosing += delegate(object sender, FormClosingEventArgs e) { e.Cancel = busy; };
            install.Click += async delegate {
                if (bar.Value == 100) { form.Close(); return; }
                string from = source.Text, to = target.Text.Trim();
                busy = true;
                select.Enabled = choose.Enabled = target.Enabled = install.Enabled = false;
                try
                {
                    status.Text = "Copying game data and verifying the new client...";
                    await Task.Run(() => Install(from,to,n => form.Invoke(new Action(() => bar.Value = n))));
                    status.Text = "Installed. Run SwgClient_r.exe in the new folder above. See READ-ME.txt for server settings.";
                    install.Text = "Finish";
                }
                catch (Exception e)
                {
                    MessageBox.Show(form,e.Message,"Installation stopped",MessageBoxButtons.OK,MessageBoxIcon.Error);
                    status.Text = "Check the folders and try again.";
                    select.Enabled = choose.Enabled = target.Enabled = true;
                }
                finally { busy = false; install.Enabled = true; }
            };
            Application.Run(form);
            return 0;
        }
    }
}
