# HA-Vibemote

Vibemote adds a TV remote to your Home Assistant dashboard. Choose a remote
layout, assign apps to buttons, and use Home Assistant actions to control other
devices such as a receiver or lights.

For Android and Fire TV, the integration discovers installed apps over the
existing Android Debug Bridge (ADB) connection. It caches app names and icons
so saved launchers remain visible when the TV is offline. Apple TV and Roku
use the sources provided by their Home Assistant integrations.

## Installation

### Android TV and Fire TV

1. Enable network debugging on the TV or player. Set up
   [Android Debug Bridge](https://www.home-assistant.io/integrations/androidtv/)
   in Home Assistant and authorize the connection on the TV. Confirm the ADB
   media player can launch apps. On compatible devices, you can also pair
   [Android TV Remote](https://www.home-assistant.io/integrations/androidtv_remote/)
   for navigation. App discovery requires ADB.
2. In HACS, open **Custom repositories**, add
   `https://github.com/LukaHummel/HA-Vibemote` as an **Integration**, and download
   **Vibemote**. For a manual install, copy
   [vibemote_apps](custom_components/vibemote_apps/) into
   `/config/custom_components/` or extract the [install ZIP](#releases) into
   `/config/`.
3. Restart Home Assistant. Open **Settings → Devices & services → Add integration
   → Vibemote**. Select the ADB media player and enable **Include system apps**
   if you want preinstalled apps. Repeat for each TV.
4. Under **Settings → Dashboards → Resources**, register
   `/vibemote/frontend/HA-Vibemote.js` once as a **JavaScript Module**.
5. Reload the dashboard and select **Add card → Vibemote Card**. Choose the
   device family, model, and the same ADB media player. Select apps for the
   launcher buttons and save. The first scan can take several minutes.

See the [integration guide](custom_components/vibemote_apps/README.md) for YAML
setup, filtering, cache locations, and icon troubleshooting.

### Apple TV and Roku

Set up [Apple TV](https://www.home-assistant.io/integrations/apple_tv/) or
[Roku](https://www.home-assistant.io/integrations/roku/) in Home Assistant.
If Vibemote already serves the card for another TV, reuse that resource.

For a standalone installation, copy the **entire contents** of
[frontend](custom_components/vibemote_apps/frontend/) into
`/config/www/vibemote/`, including the `lit/` directory. Add
`/local/vibemote/HA-Vibemote.js` as a **JavaScript Module** under dashboard
resources. Reload the dashboard, add **Vibemote Card**, and select the model,
media player, and matching remote entity.

### Moving an existing installation

Back up your dashboard YAML and note the ADB media player and system-app setting
for each TV. Remove the previous integration entries and dashboard resource.
If you used HACS, register the new repository URL as an **Integration**.

Home Assistant treats `vibemote_apps` as a new integration. Set up each TV again
or change the integration key in your YAML to `vibemote_apps:`. The new catalog
starts with an empty cache. Update any automations that reference the previous
sensors. In each dashboard card, change `type` to `custom:vibemote-card`.
Keep your device settings, launcher assignments, and button overrides. Register
only the resource for your installation method and reload the dashboard.

## Card configuration

The visual editor lists supported models for Amazon Fire TV, Apple TV,
Chromecast and Google TV, Homatics, NVIDIA Shield, onn., Roku, and Xiaomi.
Use the editor to get the correct model ID for your device or consult the
[device definitions](custom_components/vibemote_apps/frontend/supported-devices.js).
For a remote driven entirely by overrides, select **None / Other**.

### YAML examples

Replace the example entities and apps with ones available on your device.

```yaml
type: custom:vibemote-card
entity: media_player.fire_tv_192_168_1_30
device_family: amazon-fire
device_type: fire_tv_4_series
compatibility_mode: default
app_launch_1: source:com.amazon.firebat
app_launch_2: source:com.netflix.ninja
app_launch_3: source:com.google.android.youtube.tv
scale: 85
```

```yaml
type: custom:vibemote-card
entity: media_player.apple_tv_4k_2nd_gen
device_family: apple-tv
device_type: appletv-4k-gen2
compatibility_mode: default
apple_tv_remote_entity: remote.apple_tv_4k_2nd_gen
app_launch_1: source:TV
app_launch_2: source:MLB
visible_name_text: Game Room
name_position: top
button_overrides:
  mute-button:
    script: receiver_mute_script
```

```yaml
type: custom:vibemote-card
entity: media_player.android_tv_192_168_107_209
device_family: nvidia-shield
device_type: shield-tv-pro-2019
compatibility_mode: default
android_tv_remote_entity: remote.shield
scale: '100'
app_launch_1: source:com.netflix.ninja
app_launch_2: source:com.google.android.youtube.tv
```

### Card options

| Setting | Purpose |
| --- | --- |
| `type` | Use `custom:vibemote-card`. |
| `entity` | Media player for the selected device, or `none` for a remote driven by overrides. |
| `device_family`, `device_type` | Family and model IDs from the editor. For **None / Other**, use `none` and `other`. |
| `apple_tv_remote_entity`, `roku_remote_entity` | Matching remote entity for Apple TV or Roku. |
| `android_tv_remote_entity` | Optional associated Android TV Remote entity. |
| `compatibility_mode` | On supported devices, choose `default`, `strong`, or `event0` through `event13`. |
| `defaultRemoteStyle_override` | Choose a different remote layout in the editor. |
| `app_launch_1`, `app_launch_2`, … | Assign one [app](#app-launchers) or [custom launcher](#custom-launchers) per slot. |
| `adaptive_icon_backgrounds` | Remove solid backgrounds within discovered app icons. Defaults to `false`. |
| `adaptive_icon_contrast` | Improve low-contrast logo colors when adaptive backgrounds are enabled. Defaults to `false`. |
| `icon_overrides` | Override either adaptive setting for a specific app ID on this card. |
| `button_overrides` | [Change or hide a button](#button-overrides). |
| `hdmi_1` through `hdmi_4` | Input labels on layouts with HDMI buttons. |
| `scale_mode`, `scale` | [Size the card](#scaling) as a percentage. Defaults to `fixed` at 100. |
| `visible_name_text`, `visible_name_text_color`, `name_position` | Device label, color, and position (`top`, `bottom`, or `hidden`). |
| `show_version_number`, `hide_button_highlights` | Show the frontend version or hide button status indicators. |
| `show_media_controls` | Show additional media controls on Chromecast layouts. |
| `use_theme_background`, `hide_button_group_frame`, `useCustomSkin`, `skin`, `dpad_style` | Customize the background, frames, color, and directional pad on launcher layouts AL1 and AL2. |

### Scaling

Set `scale_mode: viewport-height` and `scale: 90` to use up to 90% of the
visible dashboard height, including the launcher rows and device name.
Use `viewport-width` to size against the dashboard width. Both modes account
for headers, sidebar, padding, and space above the card. At 100% or below
the remote also fits the other dimension. Higher values allow scrolling.
Use `fixed` for a percentage of the remote's original size.

## App launchers

The editor lists apps for the selected TV. Only assigned apps appear on the
remote. An app's name replaces its icon if the image cannot load.

Turn on **Adaptive icon backgrounds** above the app selectors or set
`adaptive_icon_backgrounds: true` in the card YAML. The card removes solid backgrounds
from icons and TV banners while preserving the original button color, outline,
shadow and highlights. The button face shows through small spaces inside
letters when their color closely matches the background.
The card keeps the original artwork when it detects transparency or a varied
border, when compression makes cleanup unreliable, or when the browser blocks
pixel access. Cached images, text buttons,
custom launchers and legacy artwork stay unchanged.

With adaptive backgrounds on, select **Improve logo contrast** or set
`adaptive_icon_contrast: true` to lighten or darken hard-to-read logo colors.
The card targets a 3:1 contrast ratio against each button face, using an
average for gradients. It also works on icons with transparent edges.
Colors that already meet the target and banners that retain their opaque
backgrounds stay unchanged.

Open **Icon settings** below an assigned app with artwork to override either
setting. Choose **On**, **Off** or **Card default**. The contrast control appears
when adaptive backgrounds are on for that app. Settings follow the app when
you move it and apply to every occurrence on this card.

In YAML, use the app ID without the `source:` prefix or URI encoding. Omit a
setting to inherit the card default. This example keeps the original Netflix
icon and adapts Spotify's background without changing its logo colors.

```yaml
app_launch_1: source:com.netflix.ninja
app_launch_2: source:com.spotify.tv.android
adaptive_icon_backgrounds: true
adaptive_icon_contrast: true
icon_overrides:
  com.netflix.ninja:
    adaptive_icon_backgrounds: false
  com.spotify.tv.android:
    adaptive_icon_contrast: false
```

The editor stores `source:` followed by a URI-encoded ID. For example, use
`app_launch_1: source:com.netflix.ninja` for an Android package or
`app_launch_1: source:An%20App` for a native source named "An App".
Existing display names and static IDs such as `netflix` still work in YAML.
Selecting a discovered app replaces the previous assignment for that slot.

## Custom launchers

Define scripts and actions in YAML. Reference each launcher by its
`friendly_name` or, if omitted, its `label`. You can also set `image_path`,
`color`, and `background` to customize the button.

```yaml
custom_launchers:
  - friendly_name: Movie time
    label: Movie
    script: movie_time
  - friendly_name: Reading lamp
    icon: mdi:lamp
    action: light.toggle
    target:
      entity_id: light.reading_lamp
    data:
      brightness_pct: 75
app_launch_1: customlauncher Movie time
app_launch_2: customlauncher Reading lamp
```

## Button overrides

Add `button_overrides` to the card YAML to run a script, call an action, or
hide a button. Overrides take precedence over built-in commands.

```yaml
button_overrides:
  mute-button:
    script: receiver_mute_script
  volume-down-button:
    script: receiver_volume_down_script
  volume-up-button:
    action: media_player.volume_up
    target:
      entity_id: media_player.receiver
  power-button:
    hidden: true
```

<details>
  <summary>Available button IDs</summary>

- `app-switch-button`
- `apps-button`
- `back-button`
- `blue-button`
- `bookmark-button`
- `center-button`
- `channel-down-button`
- `channel-up-button`
- `down-button`
- `fastforward-button`
- `green-button`
- `hamburger-button`
- `headset-button`
- `home-button`
- `info-button`
- `input-button`
- `keyboard-button`
- `left-button`
- `live-button`
- `magic-star-button`
- `mute-button`
- `num0-button`
- `num1-button`
- `num2-button`
- `num3-button`
- `num4-button`
- `num5-button`
- `num6-button`
- `num7-button`
- `num8-button`
- `num9-button`
- `options-button`
- `patchwall-button`
- `playpause-button`
- `power-button`
- `profile-button`
- `programmable-one-button`
- `programmable-two-button`
- `reboot-button`
- `red-button`
- `replay-button`
- `rewind-button`
- `right-button`
- `search-button`
- `settings-button`
- `sleep-button`
- `subtitle-button`
- `tv-button`
- `up-button`
- `volume-down-button`
- `volume-up-button`
- `yellow-button`

</details>

## Troubleshooting

**Card missing after an update.** Restart Home Assistant after updating the
integration. Check the resource URL, then fully reload the dashboard tab.
The editor shows the loaded Vibemote frontend version.

**App missing.** Confirm the card and the integration use the same ADB media
player. Enable **Include system apps** for preinstalled apps. Select
**Refresh app catalog** in the editor. See the [catalog guide](custom_components/vibemote_apps/README.md#app-discovery)
if the catalog stays empty.

**Buttons do not respond.** Verify the device family, model, media player, and
associated remote. Check the entities are available. If the editor offers
**Compatibility Mode**, start with the default, then try **Strong** or test
the available event numbers one at a time.

**Volume, mute, or power fails.** A physical remote may use infrared for
these buttons. Enable HDMI-CEC on the player, TV, and receiver where supported,
or use a [button override](#button-overrides) to control the receiver directly.

On Chromecast and Google TV, Vibemote sends volume and mute keys through ADB
even when Android TV Remote handles navigation. Before each built-in volume
command it checks Google's separate CEC volume-forwarding setting and enables
it if disabled. Older firmware without this setting still receives the key.
To inspect the setting, send `cmd hdmi_control cec_setting get volume_control_enabled`
using `androidtv.adb_command` and read the media player's `adb_response`.
A value of `0` means forwarding is disabled.

## Repository layout

`custom_components/vibemote_apps/` is the installable integration. Its `frontend/`
directory is the single source for the dashboard card, served directly by Home
Assistant and included in HACS installs and ZIP archives. There is no separate
`dist/` tree or copy step.

| Path | Purpose |
| --- | --- |
| `custom_components/vibemote_apps/frontend/HA-Vibemote.js` | Card, editor, and device command handling |
| `custom_components/vibemote_apps/frontend/app-catalog.js` | Catalog matching and shared app lookup indexes |
| `custom_components/vibemote_apps/frontend/adaptive-icons.js` | Local background removal for discovered app artwork |
| `custom_components/vibemote_apps/frontend/remote-layouts.js` | Masonry and Sections dashboard sizing |
| `custom_components/vibemote_apps/frontend/remote-styles.js` | Static remote styles |
| `custom_components/vibemote_apps/frontend/supported-devices.js` | Device definitions |
| `custom_components/vibemote_apps/frontend/launcher-buttons.js` | Legacy launcher commands and artwork retained for YAML compatibility |
| `custom_components/vibemote_apps/apps.py` | Installed-app discovery, APK metadata, and icon caching |
| `scripts/` | Version checks and install ZIP packaging |
| `tests/` | Backend, packaging, and browser regression tests |
| `build/` | Generated install archives, ignored by Git |

## Development

Edit the frontend modules directly. The card uses bundled Lit and relative ES
module imports, with no npm installation or compilation step. Read
[AGENTS.md](AGENTS.md) for repository-specific constraints, including immutable
state/config caches, legacy YAML support, and cleanup of held remote commands.

Run the relevant checks from the repository root:

```sh
python3 scripts/bundle.py --check
python3 -m unittest discover -s tests -p 'test_*.py'
node tests/run.mjs
node tests/run-viewport-scaling.mjs
node tests/run.mjs catalog-layout.html
node tests/run.mjs editor.html
node tests/run.mjs commands.html
```

Browser checks require Node.js and Chromium/Chrome. Set `CHROMIUM_BIN` if the
executable is not named `chromium`; no development server or real TV is needed.
Python tests skip Home Assistant setup-flow checks unless their optional
dependencies are installed. See [tests/README.md](tests/README.md) for that setup
and a description of each suite. CI runs the browser suites, packaging checks,
setup-flow tests, and a separate Python 3.14 runtime dependency check.

The integration version in `custom_components/vibemote_apps/manifest.json`
controls the card's `VibemoteFrontendVersion` marker. After changing that version,
run `python3 scripts/bundle.py` to update the marker; `--check` verifies the two
match without writing files.

Build an installable archive with the following command.

```sh
python3 scripts/bundle.py --check --zip build/vibemote.zip
```

Extract the archive into Home Assistant's `/config/` directory. Generated
archives stay under the ignored `build/` directory.

## Releases

For manual installation, download `vibemote.zip` from
[GitHub Releases](https://github.com/LukaHummel/HA-Vibemote/releases) and
extract it into `/config/`. To verify the download, save `vibemote.zip.sha256`
beside it and run `sha256sum --check vibemote.zip.sha256`. HACS installs the
integration directly from the tagged source tree.

### Publishing a version

1. Set the stable version in `custom_components/vibemote_apps/manifest.json`
   and run `python3 scripts/bundle.py`. Commit both the manifest and the stamped
   frontend with the changes for that release.
2. Push to `main` and check [CI and release](https://github.com/LukaHummel/HA-Vibemote/actions/workflows/validate.yml).
   Branch pushes, pull requests, and **Run workflow** provide a `vibemote`
   artifact containing the ZIP and checksum for 14 days. Use **Run workflow**
   to rehearse a build without publishing.
3. From the commit you want to release, push a new `vMAJOR.MINOR.PATCH` tag
   matching the manifest. For example, for version `0.3.1` run

   ```sh
   python3 scripts/bundle.py --release-tag v0.3.1
   git tag v0.3.1
   git push origin refs/tags/v0.3.1
   ```

The tag starts a fresh validation run. After HACS, packaging, browser,
Home Assistant setup, and Python 3.14 dependency checks pass, the release job
verifies the checksum and confirms the tag still points to the tested commit.
It publishes both files with generated release notes. Only that job gets
write access. For a transient failure, rerun the failed jobs on the original
tag push. For a code fix, publish a new version.
