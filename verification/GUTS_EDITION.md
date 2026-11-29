# GUTS Edition appearance verification

GHOST Settings → Appearance controls the welcome wallpaper, navigator artwork, intro, loading art and motion preferences. The selectors reference local files in place. Moving a file requires selecting it again. Original Ghost and System are available alongside GUTS Edition and Custom. Reset theme clears the artwork selections and restores Original Ghost.

## Native workflow checks

- Opened the installed, ad hoc signed application with DesktopPets, verified the themed workbench and populated native function navigator through macOS Accessibility, and verified the bundle with codesign.
- Exercised a native test copy with its own preference domain and registry. Switched from GUTS to Original Ghost and Custom through the picker. Read back the selection and restored artwork across launches. Selected generated GIF, PNG and MP4 files through the macOS file panel.
- Captured the native welcome window with static and video backgrounds. Captured a MOV intro with branding, subtitle and a visible video frame. Activating Skip returned to the welcome screen.
- Ran scripts/guts-media-check.sh with generated fixtures. It checks the production player across two loop boundaries in each movie format, pause, mute, teardown, image acceptance, preference restoration, minimize and restore. It exercises Reduce Motion and analysis-performance decisions directly through the production playback policy. The system-wide Reduce Motion preference was not changed.
- Ran the packaged MCP function-context stdio regression suite with its isolated registry, including evidence, authorization and revocation checks. Ran scripts/titan-desktop-tests.sh for native navigation and comparison inspection.

## Welcome window overhead

Apple M4, macOS 27.2.1. Each condition used two fresh native app processes in forward and reverse order. The intro was disabled. After a 2.5-second settling interval, six samples were taken one second apart. CPU is elapsed process CPU time divided by wall time, where 100% is one core. RSS is the mean resident size sampled by ps. The video was a one-second, 320 × 180, 12 fps H.264 loop. Native window captures confirmed which wallpaper was visible.

| Appearance | Mean CPU | Mean RSS |
| --- | ---: | ---: |
| Original Ghost | 0.17% | 106.7 MiB |
| GUTS, static | 0.50% | 135.9 MiB |
| GUTS, video | 3.46% | 140.9 MiB |

These short measurements cover the GHOST window process on the welcome screen. WindowServer, media services, GPU energy, high-resolution assets and long-session memory behavior were outside the measurement.
