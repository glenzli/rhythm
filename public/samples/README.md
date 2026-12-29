# Bundled instrument audio

Rhythm bundles single-note recordings and a synthesized Pad for offline playback. Plucked and struck instruments use mono 44.1 kHz MP3. Cello, flute, string ensemble, and Pad use mono 44.1 kHz WAV with crossfaded sustain loops.

- Acoustic piano uses 352 single-note recordings for 88 keys at four velocity layers, with equal-power crossfades near the recorded dynamic boundaries. Bundled files preserve the relative levels of the original recordings. [Meta Piano by the Meta Creative Audio team, CC0](https://github.com/facebookincubator/Meta-open-sound/blob/514c926efecdb3c7812bf00eedf8e5c8d61dd681/systems/instruments/meta-piano/README.md).
- Nylon guitar, steel-string guitar and fingered electric bass come from the same Meta Open Sound project. [Meta Open Sound](https://github.com/facebookincubator/Meta-open-sound).
- Marimba, bass drum, snare and hi-hat from the [Versilian Community Sample Library](https://github.com/sgossner/VCSL) by Versilian Studios LLC.
- Cello section, flute, and the cello, viola, and violin sections used in the string ensemble from [VS Chamber Orchestra 2 Community Edition](https://versilian-studios.com/vsco-community/) by Versilian Studios and Ivy Audio. Recordings by Sam Gossner and Simon Dalzell. Sample editing by Elan Hickler / Soundemote. [Pinned source and license](https://github.com/sgossner/VSCO-2-CE/tree/440300901dfe9275fd84e0b7763af1f8443ae62e).
- Clean electric guitar from [Electric Guitar FSBS (clean)](https://github.com/freepats/electric-guitar-FSBS-clean) by FreePats, CC0 1.0.
- Low and high toms, crash, and ride from [Virtuosity Drums](https://versilian-studios.com/virtuosity-drums/) by Versilian Studios and Karoryfer Samples, performed by Austin McMahon. [Source and CC0 1.0 license](https://github.com/sfzinstruments/virtuosity_drums).
- Electric piano from [Wurlitzer EP200 Electric Piano v1.1](https://github.com/sfzinstruments/GregSullivan.E-Pianos/tree/8c3e581acda3594b553948ff0222d4f84a698376) by Greg Sullivan, with SFZ mapping by kinwie, under [CC BY 3.0 Unported](https://creativecommons.org/licenses/by/3.0/). Rhythm uses selected notes from the medium layer, trims and tunes them, normalizes the gain, and converts them to mono MP3.

The manifest records each recording's source commit, path, Git blob hash and license. The fetch script verifies the original bytes, blends the recorded string sections, and generates the Warm Pad from additive oscillators. Run `python3 scripts/fetch-samples.py --instrument piano` from the project to regenerate the acoustic piano bank. Piano uses an exact recording at each pitch. The remaining pitched instruments select the nearest recorded or synthesized pitch and adjust its playback rate.

[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) · [CC BY 3.0 Unported](https://creativecommons.org/licenses/by/3.0/)
