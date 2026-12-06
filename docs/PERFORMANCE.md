# Rendering measurements

Chrome 158 with hardware WebGL through ANGLE Direct3D 11 on AMD Radeon integrated graphics. The browser viewport was 1280 × 850 and the Sequence Lab canvas was 955 × 571 at a device pixel ratio of 1. The default nine-level model used seed 1. A browser automation run sampled recent animation-frame intervals during playback for about 2.4 seconds per mode, including normal browser rendering. The 30-member study below includes one draw for all ghosts.

| View | Mean fps | Mean ms/frame | Draw calls | Triangles | Estimated buffers and targets |
|---|---:|---:|---:|---:|---:|
| One building with damage shader | 60.0 | 16.67 | 2 | 3,672 | 0.62 MiB |
| Building and 30 ghosts | 60.0 | 16.67 | 3 | 26,712 | 0.62 MiB |
| Same, simplified geometry | 60.0 | 16.67 | 3 | 24,828 | 0.62 MiB |
| Same ensemble with free clipping and section caps | 60.0 | 16.67 | 4 | 26,875 | 0.63 MiB |
| Three scissored stage viewports | 60.0 | 16.67 | 6 | 11,016 | 0.62 MiB |
| Split stereo with lens correction | 58.4 | 17.13 | 5 | 7,346 | 4.77 MiB |

The worker took **26.73 seconds** for 30 samples, five intensity levels and the nominal sequence. The measurement is wall time and will vary with the model and machine. Simplified geometry reduced triangles by 7.1% with the 30-ghost view. Both runs were close to the display cadence, with no measurable frame-rate change. The values are browser frame intervals.

The memory column estimates geometry, instance buffers, and offscreen color and depth targets. The browser does not give the driver’s full allocation or GPU memory residency through these counters. Unused instance capacity is included. See the [raw measurements](../validation/render-performance.json).

The numerical results, first-person and stereo modes, and ensemble rendering were exercised on a laptop. Phone layout can be tested in responsive mode, but physical gyroscope, vibration and phone lens calibration need a real device. WebXR was left out because the Immersive Web Emulator validation was unavailable.
