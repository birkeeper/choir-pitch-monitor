# Choir-pitch-monitor
The choir-pitch-monitor is a Web-based tool that shows how well a choir stays in tune. You load a recording of a choir singing a song, and it shows, over the course of the song, how far the ensemble as a whole has drifted from equal temperament and how far the individual voices are spread around each other. A second chart shows the pitches that were detected, so you can see where in the song things went off. It is aimed at choir directors and singers who want to find out where and when a piece sags, and by how much.

Everything happens on your own device. The recording is analysed in the browser and is never uploaded anywhere.

## Usage
Use this link [https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html](https://birkeeper.github.io/choir-pitch-monitor/pitch_monitor.html) to start the pitch monitor. It should work in many different browsers on many operating systems, including Android, iOS, Windows and MacOS.

1. Press the folder button and choose a recording (FLAC, WAV or MP3) of a choir, preferably a single recording of the whole ensemble. The file is decoded and analysed; the progress bar shows how far it is.
2. Choose the key the song starts in. If the song changes key, tick the keys it changes to under "other keys". The tool needs this to tell a choir that has sunk by a few cents from one that has changed key.
3. Play the recording. The playhead moves through both charts, and the numbers above the chart show the drift, the spread and the key at that moment.
4. Move the pointer over a chart (or drag a finger along it on a touch screen) to read the values at any moment. Tap or click to jump there in the recording.

What is shown:
- **drift**: how far the ensemble as a whole sits above or below equal-tempered pitch (A = 440 Hz), in cents. A choir that goes flat shows as a line sinking below 0. A hundred cents is a semitone.
- **spread**: how far the sounding voices lie apart from the ensemble's pitch, in cents. A tight ensemble has a low spread.
- **pitch**: the detected pitches over time. Each pitch is coloured from green to red by how far it is from the nearest note of the key in equal temperament, drift included.
- **smoothness**: the window over which drift and spread are measured. A shorter window follows quick changes, a longer one is steadier.
- **zoom**: a fisheye zoom of the time axis around the pointer, or the playhead, to look closely at a stretch of the song.

Both charts are causal: the value shown at a moment uses only the audio up to that moment, as a live display would.

The first time you run it, the application downloads the analysis model and the TensorFlow.js library. After that it is stored in cache and the application can also run offline.

It is possible to install the app to the home screen of your smartphone by using "Add to Home Screen". When you do that, it will behave more like a full screen app. However, if you want to have a good user experience, run the app on a tablet or laptop.

<p align='center'>
    <img src="./icons/Screenshot_v1.0.0.png" style="display: block; margin: auto; width: 100%;" />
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
Copyright © 2026 Birkeeper. Licensed under the MIT License, see the [LICENSE](LICENSE) file. Some parts have a different license: the analysis model, the bundled TensorFlow.js and the clef in the logo are third-party or derived work. Please check [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
