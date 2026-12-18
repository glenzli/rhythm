# Bundled instrument audio

Rhythm uses selected CC0 recordings from the following projects, converted to mono 44.1 kHz MP3 for offline playback.

- Piano and nylon guitar — Meta Open Sound, Meta Creative Audio team. https://github.com/facebookincubator/Meta-open-sound (CC0 1.0).
- Bass drum, snare and hi-hat — Versilian Community Sample Library, Versilian Studios LLC. https://github.com/sgossner/VCSL (CC0 1.0).

The manifest records the precise source commit, path and Git blob hash for each recording. The fetch script verifies original bytes before preparing the previews. The audio engine plays the closest recorded pitch with the corresponding equal-tempered playback rate and an amplitude envelope.

License: https://creativecommons.org/publicdomain/zero/1.0/
