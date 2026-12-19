# HA-Vibemote tests

Run `node tests/run.mjs` with Node.js and Chromium installed. Set `CHROMIUM_BIN` if the browser has a different executable name or path.

The tests load the integration’s bundled modules and bundled Lit in headless Chromium with mock Home Assistant data. They check render suppression, relevant state updates, entity registry changes, configuration events, growing launcher dropdowns, catalog isolation, service dispatch, and all supported device models. They require no npm packages or local web server.

These tests do not connect to Home Assistant or send commands to real devices.

Run `node tests/run-viewport-scaling.mjs` for viewport height and width scaling checks, proportions across seven remote styles, launcher rows, resize handling, switching modes, editor configuration, and disconnect/reconnect cleanup. They also cover overlapping headers, card offsets, restored scroll positions, and fitting both dimensions at 100% or below. The same Chromium setup applies.

Additional frontend regressions use the same runner:

```sh
node tests/run.mjs catalog-layout.html
node tests/run.mjs editor.html
node tests/run.mjs commands.html
```

These cover shared catalog indexes and invalidation, saved launcher compatibility,
layout sizing, safe custom labels, editor selections and render immutability,
manual catalog refresh and recovery after restart, and click/hold cancellation
and device command dispatch. The command tests use
controlled timers so they can check repeated holds and cleanup without sending
commands to a real device.

Run `python3 -m unittest discover -s tests -p 'test_*.py'` for backend
catalog tests. These use a mocked ADB transport and APK extractor to verify
system-app filtering, launcher filtering, display names, caching across restarts,
package installs/updates/removal, in-place version changes, failed extraction
retries, concurrent refreshes, and transport failures. Synthetic resource tables also test
sparse and dense APK label resolution, compact entries, and string encodings. No
Home Assistant or third-party Python dependencies are needed for these tests.

The real APK extractor requires the dependencies in the integration manifest.
The automated tests use fixtures. Testing on a TV is still needed to verify
device compatibility.

Edit frontend files directly in `custom_components/vibemote_apps/frontend/`;
the browser tests load those same files, with no copy or build step.
`python3 scripts/bundle.py --check` checks that the frontend version matches
`manifest.json`. After changing the manifest version, run
`python3 scripts/bundle.py` to update the frontend version marker. The Python
suite also builds an archive in a temporary directory and checks all runtime
files are included, without Python caches.

The setup-flow tests use Home Assistant. Run them in isolation with Python 3.13.

```sh
python3.13 -m venv /tmp/vibemote-ha-tests
/tmp/vibemote-ha-tests/bin/pip install -r tests/requirements-setup.txt
/tmp/vibemote-ha-tests/bin/python -m unittest discover -s tests -p 'test_config_flow.py'
```

These exercise the real config-flow classes with mocked registries and entry
managers, covering ADB-only choices, system-app defaults, duplicate prevention,
YAML import, per-TV options, setup retries, platform forwarding and removal,
catalog recovery after ADB reconnects, and sensor refresh/listener cleanup.
The dependency-free suite skips these tests; CI runs them separately with Home
Assistant installed. They do not connect to a TV.

CI also installs the integration manifest's actual runtime requirements in a clean
Python 3.14 environment using binary distributions only, then imports the APK
parser and runs the catalog tests. This catches packaging failures that unit
mocks and an older Home Assistant test environment cannot detect.

Persistent-icon regressions cover identical image content retaining its URL and
file timestamp, changed content receiving an immutable URL, old URL retention,
missing/failed extractions and mid-pull disconnects preserving previous icons,
offline restart restoration, and dashboard rendering from cached metadata while
discovery remains unavailable. A regression test writes to Home Assistant's
state machine and verifies that the TV identifier and icon URLs reach clients
when the count becomes unknown. Chromium checks the visible icon on disconnect
and on a fresh card before the media player loads.
