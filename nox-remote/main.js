const { app, BrowserWindow, ipcMain, desktopCapturer, screen } = require('electron');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { exec, spawn } = require('child_process');

let robot = null;
try {
  robot = require('robotjs');
} catch (e) {
  console.log('[MAIN] robotjs nu este prezent, se folosește runner-ul nativ.');
}

app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
app.commandLine.appendSwitch('enable-usermedia-screen-capturing');

let mainWindow;
let winMouseWorker = null;

function isWaylandSession() {
  return process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY);
}

// Inițializare proces nativ persistent pentru Windows (fără lag / fără lansări repetate de PowerShell)
function initWindowsMouseWorker() {
  if (process.platform !== 'win32') return;

  const csCode = `
    using System;
    using System.Runtime.InteropServices;
    using System.Windows.Forms;
    using System.Drawing;

    class Program {
        [DllImport("user32.dll")]
        public static extern void mouse_event(int dwFlags, int dx, int dy, int dwData, int dwExtraInfo);

        static void Main() {
            string line;
            while ((line = Console.ReadLine()) != null) {
                try {
                    var parts = line.Split(' ');
                    if (parts[0] == "MOVE") {
                        int x = int.Parse(parts[1]);
                        int y = int.Parse(parts[2]);
                        Cursor.Position = new Point(x, y);
                    } else if (parts[0] == "CLICK") {
                        int flag = int.Parse(parts[1]);
                        mouse_event(flag, 0, 0, 0, 0);
                    } else if (parts[0] == "SCROLL") {
                        int delta = int.Parse(parts[1]);
                        mouse_event(0x0800, 0, 0, delta, 0);
                    }
                } catch {}
            }
        }
    }
  `;

  const psCommand = `Add-Type -TypeDefinition @"\n${csCode}\n"@ -ReferencedAssemblies "System.Windows.Forms","System.Drawing" -OutputAssembly "$env:TEMP\\nox_mouse.exe"; & "$env:TEMP\\nox_mouse.exe"`;

  winMouseWorker = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand]);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1050,
    height: 700,
    title: "Nox Remote Control",
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  if (process.platform === 'linux' && isWaylandSession()) {
    console.warn('[MAIN] Sesiune Wayland detectată. Pentru control complet 1:1 al mouse-ului și tastaturii pe Linux, folosește o sesiune X11.');
  }
  initWindowsMouseWorker();
  createWindow();
});

app.on('window-all-closed', () => {
  if (winMouseWorker) winMouseWorker.kill();
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-screen-sources', async () => {
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    return sources;
  } catch (err) {
    return [];
  }
});

// Generare ID unic per PC (persistent) și Parolă aleatorie la fiecare pornire
ipcMain.handle('get-credentials', async () => {
  const configPath = path.join(app.getPath('userData'), 'nox-id.json');
  let rawId = '';

  if (fs.existsSync(configPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      rawId = data.rawId;
    } catch (e) {}
  }

  if (!rawId) {
    const interfaces = os.networkInterfaces();
    let mac = '';
    for (const name of Object.keys(interfaces)) {
      for (const net of interfaces[name]) {
        if (!net.internal && net.mac && net.mac !== '00:00:00:00:00:00') {
          mac = net.mac;
          break;
        }
      }
      if (mac) break;
    }
    const hash = crypto.createHash('md5').update(mac || os.hostname()).digest('hex');
    rawId = parseInt(hash.substring(0, 8), 16).toString().padStart(9, '0').slice(0, 9);

    try {
      fs.writeFileSync(configPath, JSON.stringify({ rawId }));
    } catch (e) {}
  }

  const formattedId = rawId.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  const password = Math.floor(1000 + Math.random() * 9000).toString();

  return { rawId, formattedId, password };
});

// Simularea fizică a acțiunilor de mouse și tastatură
ipcMain.on('execute-input', (event, input) => {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.bounds;

  const targetX = Math.floor(input.x * width);
  const targetY = Math.floor(input.y * height);

  // 1. RobotJS (dacă este prezent)
  if (robot) {
    try {
      if (input.action === 'mousemove') {
        robot.moveMouse(targetX, targetY);
      } else if (input.action === 'mousedown') {
        robot.mouseToggle('down', input.button || 'left');
      } else if (input.action === 'mouseup') {
        robot.mouseToggle('up', input.button || 'left');
      } else if (input.action === 'keydown') {
        robot.keyTap(input.key.toLowerCase());
      } else if (input.action === 'wheel') {
        robot.moveMouse(targetX, targetY);
        robot.scrollMouse(0, input.direction === 'down' ? -120 : 120);
      }
      return;
    } catch (err) {}
  }

  // 2. Execuție rapidă pe WINDOWS (prin Worker persistent)
  if (process.platform === 'win32' && winMouseWorker && winMouseWorker.stdin) {
    if (input.action === 'mousemove') {
      winMouseWorker.stdin.write(`MOVE ${targetX} ${targetY}\n`);
    } else if (input.action === 'mousedown' || input.action === 'mouseup') {
      const isRight = input.button === 'right';
      const isDown = input.action === 'mousedown';
      const flag = isRight ? (isDown ? 8 : 16) : (isDown ? 2 : 4);
      winMouseWorker.stdin.write(`CLICK ${flag}\n`);
    } else if (input.action === 'wheel') {
      const wheelDelta = input.direction === 'down' ? -120 : 120;
      winMouseWorker.stdin.write(`MOVE ${targetX} ${targetY}\n`);
      winMouseWorker.stdin.write(`SCROLL ${wheelDelta}\n`);
    }
  }
  // 3. Execuție pe LINUX (X11 prin xdotool)
  else if (process.platform === 'linux') {
    if (isWaylandSession()) return;

    if (input.action === 'mousemove') {
      exec(`xdotool mousemove ${targetX} ${targetY}`);
    } else if (input.action === 'mousedown') {
      const btn = input.button === 'right' ? 3 : 1;
      exec(`xdotool mousedown ${btn}`);
    } else if (input.action === 'mouseup') {
      const btn = input.button === 'right' ? 3 : 1;
      exec(`xdotool mouseup ${btn}`);
    } else if (input.action === 'keydown') {
      exec(`xdotool key ${input.key}`);
    } else if (input.action === 'wheel') {
      const btn = input.direction === 'down' ? 5 : 4;
      exec(`xdotool mousemove ${targetX} ${targetY} click ${btn}`);
    }
  }
});

// Handler pentru salvarea fișierelor primite prin DataChannel
ipcMain.handle('save-received-file', async (event, { name, buffer }) => {
  try {
    const desktopPath = app.getPath('desktop');
    const filePath = path.join(desktopPath, name);
    const fileBuffer = Buffer.from(buffer);

    fs.writeFileSync(filePath, fileBuffer);
    console.log(`[MAIN] Fișier salvat pe Desktop: ${filePath}`);
    return { success: true, path: filePath };
  } catch (err) {
    console.error(`[MAIN] Eroare salvare fișier:`, err);
    return { success: false, error: err.message };
  }
});
