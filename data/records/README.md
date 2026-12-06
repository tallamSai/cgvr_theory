# Ground-motion inputs

Use [PEER NGA-West2](https://ngawest2.berkeley.edu/) or [AFAD TADAS](https://tadas.afad.gov.tr/) to obtain an accelerogram under the provider's terms. Keep your copies local and cite the event, station, channel, component and processing. AfterShock does not distribute either archive's recordings.

Open **Sequence Lab** and choose files with the ground-motion inputs. They are read in the browser. PEER AT2 files must declare acceleration in g and include the `NPTS=..., DT=...` header. For TADAS or another archive, export uniformly sampled time in seconds and acceleration as two CSV columns, or use one acceleration column and give the sampling interval. Match the unit selector to the source metadata. Choose baseline correction to remove the linear acceleration trend. Keep the original file so that the preprocessing can be reproduced.

The tiny files under `tests/fixtures/` are fabricated parser inputs. Their amplitudes and timing are for tests only.
