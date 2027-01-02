# Choir-pitch-monitor
The choir-pitch-monitor is a web tool that shows how well a choir stays in tune. You load a recording of a choir, or record one with your microphone. The tool shows, over the course of the song, how far the whole choir has drifted from equal temperament (tuned to 440Hz), and how far the voices are spread around each other. A second chart shows the pitches that were found, so you can see where in the song things went off. It is made for choir directors and singers who want to know where a piece sags, and by how much.

Everything happens on your own device. Your audio is analysed in the browser and is never uploaded.

## Installation
Open [https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html](https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html). It works in most browsers and devices on Android, iOS, iPadOS, Windows and macOS. For the best experience, use a tablet (e.g. iPad) or laptop.

You can add the app to the home screen of your phone or tablet, or install it on your computer. It then opens in its own window, like a normal app.
- **iPhone and iPad (Safari):** tap the Share button, choose "Add to Home Screen", keep "Open as Web App" on if you see it, then tap "Add". On iPhone, you may first need to tap the page menu button to find Share. If you do not see "Add to Home Screen", scroll down or tap "View More".
- **Android (Chrome):** tap the menu button (three dots), choose "Install app" or "Add to Home screen", then confirm.
- **Windows (Chrome or Edge):** click the install icon at the right end of the address bar, or open the menu and choose "Install Choir Pitch Monitor" (Chrome) or "Apps" > "Install this site as an app" (Edge). Then click "Install".
- **macOS (Chrome or Edge):** do the same as on Windows.
- **macOS (Safari):** choose "File" > "Add to Dock", then click "Add".

The first time, the app downloads the analysis model and other files it needs. After that, they are stored on your device, so the app also works without internet.

## Usage
1. **Load or record.** Press the folder button and choose a FLAC, WAV or MP3 file. Or press the record button to record with your microphone. The microphone button only shows live results, without saving.
2. **Choose the key.** Pick the key the song starts in. If the song changes key, tick the other keys under "other keys". The tool needs this to tell a choir that sinks a few cents from a choir that changes key.
3. **Play and look.** The playhead moves through both charts. The numbers above the charts show drift, spread and key at that moment.
4. **Look closer.** Move the pointer over a chart, or touch it, to read the values at that moment. Click or tap to jump there.
5. **Save a recording.** After you stop, give the take a name and press the download button to get a FLAC file.

### Moving through the song
- **Scroll along the time axis:** first pause the song. While it plays, the charts follow the playhead and you cannot scroll.
  - **With a mouse:** hold the left button on a chart and drag left or right.
  - **On a touch screen:** put two fingers on a chart and move them left or right. One finger does not scroll: it shows the values at that moment.
  - In a small view, you scroll the coloured bars in the same way. When the strip stands upright, drag up or down.
- Scrolling does not move the playhead. Click or tap to jump to a moment.
- Use the slider next to the play button to move quickly through the song.
- Change the playback speed or the output device (below the slider.)

### Keyboard
| Key | Action |
|---|---|
| Space | Play or pause |
| R | Start a recording, or stop it |
| M | Turn live monitoring on or off |
| Home / End | Go to the start or the end |

### What is shown
- **drift**: how far the whole choir is above or below equal-tempered pitch (A = 440 Hz), in cents. A choir that goes flat shows as a line below 0. A hundred cents is one semitone.
- **spread**: how far the voices are apart from each other, in cents. A tight choir has a low spread.
- **pitch**: the pitches that were found over time. The colour goes from green to red with the distance to the nearest note of the key, drift included.
- **smoothness**: the time window for drift and spread. A short window follows quick changes. A long window is steadier.
- **zoom**: a magnifying lens on the time axis around the pointer or the playhead. Use it to look closely at a part of the song.

<p align='center'>
    <img src="./icons/Screenshot%20v1.1.2.png" alt="The full page, with the drift, spread and pitch charts of a recording" style="display: block; margin: auto; width: 100%;" />
</p>

### Make a recording louder
A recording of a choir often sounds soft. After you record, you see two switches next to **output**: **loudness** and **claps**.

<p align='center'>
    <img src="./icons/Screenshot%20v1.1.2_recording.png" alt="The controls after a recording, with the loudness and claps switches on and a gain of +18.0 dB" width="694" />
</p>

- **loudness** makes the whole recording louder. The loudest moment comes just below the maximum level (at -2 dBFS). The number next to the switch shows how much louder it is relative to the original recording, for example **+18.0 dB**.
- **claps** is for recordings with loud, short sounds, such as claps or stamps. These sounds can stop **loudness** from making the singing much louder. With **claps** on, the app makes these sounds softer, so that the singing can be louder. When you turn on **claps**, **loudness** also turns on.

The switches change what you hear and what you download. It remembers your choice for next time.

### Small views
When you make the window small, the app changes to a small view by itself. It shows only the most important information. This is useful when you want to see your music and the app at the same time. Make the window bigger to see the full page again.

A small view shows the drift and the spread, as numbers and as coloured bars over time. With the buttons you can:
- start or stop a recording
- turn live monitoring on or off
- choose the starting key
- choose the other keys (+)

After a recording, you also see a download button.

**Small view:** you see this in a narrow window, for example the smallest Slide Over window on an iPad.

<p align='center'>
    <img src="./icons/Screenshot%20v1.1.2_large.png" alt="The large view: big drift and spread values above two coloured bands" width="380" />
</p>

**Strip view:** you see this in a very low window. You can move it to the top or the bottom of the screen. In a very narrow window, the strip stands upright. You can move it to the left or the right side of the screen.

<p align='center'>
    <img src="./icons/Screenshot%20v1.1.2_small.png" alt="The strip view: buttons, two coloured bands and the drift and spread values in one thin strip" width="553" />
</p>

### Zoomed view
Tap the button with the four arrows next to **Ensemble** to read the drift and the spread from a distance. The zoomed view looks like the small view, with much bigger numbers and thicker lines. Tap the button with the arrows pointing inward to go back to the full page. If you make the window small, you get the normal small views. When you make it bigger again, the zoomed view comes back.

### Split View and Slide Over on an iPad
You can use the app next to another app, for example the app with your sheet music. With **Split View**, the two apps are side by side. With **Slide Over**, the pitch monitor is in a small window on top of the other app. Slide Over needs iPadOS 26.2 or later.

First, turn on windowed apps:
1. Open the **Settings** app.
2. Tap **Multitasking & Gestures**.
3. Select **Windowed Apps**.

It is easiest to add the pitch monitor to your Home Screen first (see [Installation](#installation)), and then put its icon in the Dock.

**Split View**
1. Open your other app, full screen.
2. Drag the pitch monitor from the Dock to the left or right edge of the screen.
3. Drag the bar in the middle to change the size of the two apps. Make the pitch monitor narrow to see a small view.

**Slide Over**
1. Open the pitch monitor.
2. Touch and hold the window controls button at the top of the window. If the app is full screen, first swipe down from the top of the screen to see this button.
3. Tap **Enter Slide Over**.
4. Drag the handle in the bottom corner to change the size of the window.

To hide the Slide Over window, swipe it off the side of the screen. It will stop recording or showing the live view. Swipe from that side to get it back. You need to restart the recording or the live view. To stop using Slide Over, touch and hold the window controls button and tap **Exit Slide Over**.

For more information, see Apple's page [Multitask on iPad](https://support.apple.com/en-gb/125309).

### Switch off microphone enhancements
Many devices change the sound of the microphone to make speech clearer. For singing, this is not good: it can remove long notes or make parts of the choir softer. The app asks your browser to switch this off, but your device can still change the sound. Check these settings before you record.

**Windows 11**
1. Open **Settings**.
2. Go to **System** > **Sound**.
3. Under **Input**, click your microphone.
4. Set **Audio enhancements** to **Off**.

The names can be a little different on your computer. Some computers do not have this setting.

**iPhone and iPad**
1. Open the pitch monitor and tap the microphone button, so that the microphone is on.
2. Swipe down from the top right corner of the screen to open **Control Centre**.
3. Tap the controls button for the app (or **Mic Mode**). Look under **Audio & Video**.
4. Choose **Wide Spectrum**. If you do not see it, choose **Standard**. Do not use **Voice Isolation**.

Your device remembers this choice for the app. Not all models and iOS versions have Mic Mode. For more information, see Apple's page [Use Voice Isolation, Wide Spectrum or Automatic Mic Mode](https://support.apple.com/en-us/101993).

### Set the microphone level
Set the level before you record. Tap the microphone button and let the choir sing as loud as in the piece. Look at the level meter in the app. The loudest sound should stay **below -12 dBFS**. Then there is enough room (headroom) for an extra loud moment, and the sound does not distort.

Do not worry if the recording sounds soft. After recording, you can [make it louder](#make-a-recording-louder).

**Windows 11**
1. Open **Settings**.
2. Go to **System** > **Sound**.
3. Under **Input**, click your microphone.
4. Move the **Input volume** slider until the level is good.

**iPhone and iPad**

With iOS 26.1 or iPadOS 26.1 and later, you can change the level of some built-in or connected microphones:
1. Tap the microphone button in the app.
2. Swipe down from the top right corner of the screen to open **Control Centre**.
3. Tap the controls button for the app.
4. Under **Audio Input**, move the slider until the level is good.

If you do not see the slider, you cannot change the level on your device. If the sound is too loud, put your device further away from the choir. An external microphone can have its own level knob.

### Remembered settings
The app remembers the **loudness** and **claps** switches and the recording and output device, also after an update. If a device is not there when you start the app, it uses the default device.

## How it works
The pitches are found with a neural network that estimates, for every 11.6 ms of audio, which frequencies are sounding at the same time (multiple-F0 estimation). The neural network is the note-estimation model of Bittner et al., fine-tuned for choir singing, in the spirit of the work of Cuesta et al. on multiple-F0 estimation in vocal ensembles. It is run in the browser with [TensorFlow.js](https://www.tensorflow.org/js). The peaks of its output are the detected pitches, from which the drift, the spread and the key are computed.


## Credits
This work is based on the research of:
- Rachel M. Bittner, Juan José Bosch, David Rubinstein, Gabriel Meseguer-Brocal and Sebastian Ewert - *A Lightweight Instrument-Agnostic Model for Polyphonic Note Transcription and Multipitch Estimation*, ICASSP 2022 ([arXiv:2203.09893](https://arxiv.org/abs/2203.09893)). The model in this application is derived from the model in this paper, which is also published as [Basic Pitch](https://github.com/spotify/basic-pitch).
- Helena Cuesta, Brian McFee and Emilia Gómez - *Multiple F0 Estimation in Vocal Ensembles using Convolutional Neural Networks*, ISMIR 2020, and the doctoral thesis of Helena Cuesta, *Data-driven Pitch Content Description of Choral Singing Recordings* (Universitat Pompeu Fabra, 2022). They showed how multiple-F0 estimation can be used to analyse the pitch of vocal ensembles, such as choirs. The Basic Pitch model is fine-tuned using the "model3" from [Cuesta's repository](https://github.com/helenacuesta/multif0-estimation-polyvocals) 

With thanks to:
- [TensorFlow.js](https://www.tensorflow.org/js) - for running the neural network in the browser
- [Bootstrap](https://getbootstrap.com/) - for the unified, responsive graphical interface across different devices

## License
Copyright © 2026 Birkeeper. Licensed under the MIT License, see the [LICENSE](LICENSE) file. Some parts have a different license: the analysis model and the bundled TensorFlow.js are third-party or derived work. Please check [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
