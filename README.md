# Choir-pitch-monitor
The choir-pitch-monitor is a web tool that shows how well a choir stays in tune. You load a recording of a choir, or record one with your microphone. The tool shows, over the course of the song, how far the whole choir has drifted from equal temperament, and how far the voices are spread around each other. A second chart shows the pitches that were found, so you can see where in the song things went off. It is made for choir directors and singers who want to know where a piece sags, and by how much.

Everything happens on your own device. Your audio is analysed in the browser and is never uploaded.

## Usage
Open [https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html](https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html). It works in most browsers and devices on Android, iOS, Windows and macOS. For the best experience, use a tablet or laptop.

1. **Load or record.** Press the folder button and choose a FLAC, WAV or MP3 file. Or press the record button to record with your microphone. The microphone button only shows live results, without saving.
2. **Choose the key.** Pick the key the song starts in. If the song changes key, tick the new keys under "other keys". The tool needs this to tell a choir that sinks a few cents from a choir that changes key.
3. **Play and look.** The playhead moves through both charts. The numbers above the charts show drift, spread and key at that moment.
4. **Look closer.** Move the pointer over a chart, or touch it, to read the values at that moment. Click or tap to jump there.
5. **Save a recording.** After you stop, give the take a name and press the download button to get a FLAC file.

### Moving through the song
- While the song is paused, drag along a chart to scroll. On a touch screen, use two fingers. Scrolling does not move the playhead. Click or tap to jump.
- Use the slider next to the play button to move quickly through the song.
- Change the playback speed or the output device (below the slider.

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

The first time, the app downloads the analysis model and necessary file. After that they are stored in the cache, so the app also works offline.

You can add the app to the home screen of your phone or tablet, or install it on your computer. It then opens in its own window, like a normal app.
- **iOS (Safari):** tap the Share button, choose "Add to Home Screen", then tap "Add".
- **Android (Chrome):** tap the menu button (three dots), choose "Install app" or "Add to Home screen", then confirm.
- **Windows (Chrome or Edge):** click the install icon at the right end of the address bar, or open the menu and choose "Install Choir Pitch Monitor" (Chrome) or "Apps" > "Install this site as an app" (Edge). Then click "Install".
- **macOS (Chrome or Edge):** do the same as on Windows.
- **macOS (Safari):** choose "File" > "Add to Dock", then click "Add".

<p align='center'>
    <img src="./icons/Screenshot_v1.1.0.png" style="display: block; margin: auto; width: 100%;" />
</p>

## How it works
The pitches are found with a neural network that estimates, for every 11.6 ms of audio, which frequencies are sounding at the same time (multiple-F0 estimation). The network is the note-estimation model of Bittner et al., fine-tuned for choir singing, in the spirit of the work of Cuesta et al. on multiple-F0 estimation in vocal ensembles. It is run in the browser with [TensorFlow.js](https://www.tensorflow.org/js). The peaks of its output are the detected pitches, from which the drift, the spread and the key are computed.


## Credits
This work is based on the research of:
- Rachel M. Bittner, Juan José Bosch, David Rubinstein, Gabriel Meseguer-Brocal and Sebastian Ewert - *A Lightweight Instrument-Agnostic Model for Polyphonic Note Transcription and Multipitch Estimation*, ICASSP 2022 ([arXiv:2203.09893](https://arxiv.org/abs/2203.09893)). The model in this application is derived from the model in this paper, which is also published as [Basic Pitch](https://github.com/spotify/basic-pitch).
- Helena Cuesta, Brian McFee and Emilia Gómez - *Multiple F0 Estimation in Vocal Ensembles using Convolutional Neural Networks*, ISMIR 2020, and the doctoral thesis of Helena Cuesta, *Data-driven Pitch Content Description of Choral Singing Recordings* (Universitat Pompeu Fabra, 2022). They showed how multiple-F0 estimation can be used to analyse the pitch of vocal ensembles, such as choirs. The Basic Pitch model is fine-tuned using the "model3" from [Cuesta's repository](https://github.com/helenacuesta/multif0-estimation-polyvocals) 

With thanks to:
- [TensorFlow.js](https://www.tensorflow.org/js) - for running the neural network in the browser
- [Bootstrap](https://getbootstrap.com/) - for the unified, responsive graphical interface across different devices

## License
Copyright © 2026 Birkeeper. Licensed under the MIT License, see the [LICENSE](LICENSE) file. Some parts have a different license: the analysis model and the bundled TensorFlow.js are third-party or derived work. Please check [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
