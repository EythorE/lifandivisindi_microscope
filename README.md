# Microscope Lab

Use the Lifandi Vísindi **WTM-W1** WiFi microscope (the one with the "Molnt" phone app)
on a computer: live picture, snapshots, time-lapse, and measuring tools (length, angle,
circle, area, count, colour). Works on **Windows, macOS and Linux**.

**[Download Microscope Lab](https://eythore.github.io/lifandivisindi_microscope/)** for Windows, Mac or Linux.

## Start it

1. Switch the microscope on.
2. Join your computer to the WiFi named **WTM-W1-…** (it has no password).
3. Open Microscope Lab. The microscope page opens in your browser.

**The first time:**
- **Windows:** "Windows protected your PC" → *More info* → *Run anyway*.
  When asked about network access, tick **Public networks** and click **Allow**.
- **Mac:** unzip it, move it to Applications, then **right-click → Open → Open**.
  Click **Allow** for incoming connections.
- **Linux:** double-click the download, click *Extract*, then double-click *MicroscopeLab* (choose *Execute* if asked).
  Use the *Linux (Raspberry Pi)* download on a Raspberry Pi.

Your pictures are saved in **Pictures → Microscope Lab**.

**Without the download:** install [Python 3.10+](https://www.python.org/downloads/), download this
project (**Code → Download ZIP**), then run `py app.py` (Windows) or `python3 app.py` (Mac/Linux; on Linux you may need the `python3-tk` package)
in the folder. `server.py` does the same without the window, and saves pictures in the project folder.
Install [ffmpeg](https://ffmpeg.org/download.html) too if you want time-lapse videos.

## Use it

- **Freeze** (F) the picture, then measure. **Save snapshot** (S) saves the picture,
  a copy with your measurements drawn on it, and the numbers.
- **Real units (mm):** put a ruler under the microscope, click *Set scale with a ruler…*,
  draw a line over 1 mm and type `1`. Make one scale for each zoom setting.
- **Tools** (keys 1–6): Length, Angle, Circle, Area, Count, Colour.
  Esc cancels, Backspace undoes, **CSV** downloads the measurements for a spreadsheet.
- **Time-lapse** takes a picture every few seconds and makes a video when you stop it.
  Try growing crystals, mould, or sprouting seeds.
- **Gallery** shows everything you saved (in the `captures` folder).

## Linux: keep your home WiFi at the same time

Normally the computer leaves your home WiFi while it is on the microscope's WiFi.
On Linux, the Microscope Lab window has a button **Join microscope and keep home WiFi**,
which asks for your password and connects to both. Nothing is installed: it lasts until
you restart the computer. (Most WiFi cards can do this; if yours can't, the button says so.)

## Troubleshooting

- **No picture:** check that you are on the WTM-W1 WiFi and that the microscope is on.
  Only one program can use the microscope at a time, so close the phone app.
- **"Cannot open UDP port 10900":** Microscope Lab is already running in another window.

## For tinkerers

To publish a new version of the downloads, push a tag: `git tag v1.0.1 && git push origin v1.0.1`.
GitHub builds the three apps (`.github/workflows/release.yml`) and attaches them to a release.

`scope.py` talks to the microscope and only uses the Python standard library.
`microscope.py` is a small desktop viewer, which needs `pip install pillow`.
The microscope is at `192.168.29.1`. Commands are UDP packets `JHCMD` + 2 bytes sent to
port 20000: `10 00` and `20 00` start it up, `d0 01` starts video and keeps it alive,
`d0 02` stops it. The video arrives as 1280×720 JPEGs, split over UDP packets to port 10900.
Based on [Christian Zietz's reverse engineering](https://www.chzsoft.de/site/hardware/reverse-engineering-a-wifi-microscope/).
