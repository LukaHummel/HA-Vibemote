# HA-Vibemote integration

Vibemote uses Home Assistant's Android Debug Bridge (ADB) connection to discover
launchable apps on Android and Fire TV devices. It serves the dashboard card and
publishes one app catalog sensor per TV. All dashboards share the same catalog
and cached artwork.

## Install

1. Configure Home Assistant's **Android Debug Bridge** integration for the TV and
   confirm its media player can launch apps. Android TV Remote alone is insufficient.
2. In HACS, open **Custom repositories**, add
   `https://github.com/LukaHummel/HA-Vibemote` with type **Integration**, then
   download **Vibemote**. HACS installs the backend and bundled card together.
   Alternatively, extract `vibemote.zip` into `/config/`, or copy the entire
   `vibemote_apps` directory into `/config/custom_components/vibemote_apps/`.
3. Restart Home Assistant so it loads the integration and its dependencies.
4. Open **Settings → Devices & services → Add Integration → Vibemote**.
   Select the Android Debug Bridge media player for your TV. Leave **Include
   system apps** off to list only downloaded apps, or enable it to include
   preinstalled apps. Submit the form. The first scan may take several minutes.
5. In **Settings → Dashboards → Resources**, add
   `/vibemote/frontend/HA-Vibemote.js` with type **JavaScript Module**.
   If you previously installed the standalone card, remove its old resource entry
   so the custom element is not loaded twice. For YAML-managed resources:

   ```yaml
   lovelace:
     resources:
       - url: /vibemote/frontend/HA-Vibemote.js
         type: module
   ```

6. Reload the dashboard, add a `custom:vibemote-card` card, and select apps for its
   launcher slots in the editor. Backend and frontend updates now come from the
   same integration folder; update through HACS and restart Home Assistant.

Add Vibemote again to configure another TV. Removing an entry stops polling
and removes its sensor. Cached images and shared dashboard files remain on disk.

## YAML setup

As an alternative to step 4, list your ADB media players in `configuration.yaml`
and restart Home Assistant.

```yaml
vibemote_apps:
  media_players:
    - media_player.living_room_tv
    - media_player.bedroom_tv
  include_system_apps: false
```

Vibemote imports one entry per media player and skips duplicates. Once the
entries appear under **Devices & services**, remove the YAML block to prevent
Home Assistant from importing a removed TV again on restart. Use **Configure**
on each entry to change its system-app filter independently.

## App discovery

Each device gets a sensor named `Vibemote apps <entity name>`. Discovery refreshes
every five minutes and when the ADB media player becomes available again,
including after a Home Assistant restart. Installed, removed, and updated apps
appear after the next successful scan. Open the card editor and select
**Refresh app catalog** to scan immediately, or call `homeassistant.update_entity`
on the catalog sensor from **Developer Tools → Actions**. The refresh button also
works when a matched catalog is unavailable, so you can retry after reconnecting
the TV. The first scan or a scan with many updated apps may take several minutes.
When ADB disconnects or a scan fails, the sensor reports an `unknown` app count
and keeps publishing the last saved app names and icon URLs. Saved buttons
remain visible. The editor waits for a successful scan before offering apps again.

The card first looks for a sensor whose `vibemote_entity` attribute matches the
selected media player. If there is no exact match, it can use a single catalog
on the same Home Assistant device. The card launches apps through the matched
ADB media player.

If the editor reports a missing catalog, select the same ADB media player in
the card and integration. Android and Fire TV launcher choices stay empty
without a catalog because their native source lists can include running
processes. Apple TV and Roku use their native source lists when no catalog
matches.

Only packages with a MAIN activity in the LAUNCHER or LEANBACK_LAUNCHER category
qualify. The default filter uses `pm list packages -3` to exclude system apps.
For missing preinstalled apps, turn on **Include system apps** under **Configure**
for that TV. Changing the option reloads the catalog.

## Cache and icons

Vibemote downloads one APK at a time to temporary storage and removes it after
extraction. It checks bitmap icons and TV banners. Missing names fall back to
package IDs. Vector-only artwork and resources stored only in split APKs may
leave a button with just its text label.

- `/config/.storage/vibemote_apps/` holds per-TV metadata and the last installed
  app list. Changes to package versions or APK paths trigger extraction. Older
  Fire OS versions that lack package versions rely on APK paths.
- `/config/www/vibemote_apps/` holds PNG icons up to 192 × 192 pixels. The
  `/vibemote/icons/` route serves these files without authentication. APKs and
  credentials are never stored in the public directory.

On restart, the sensor reads its cache even if ADB is offline. The `apps`
attribute describes the last successful scan. The `cached_apps` history keeps
artwork for saved buttons after an app is removed or filtered out. Those apps
stay out of the editor's choices.

Identical icons keep their URL. A changed image gets a new content-based URL
after successful retrieval. A failed extraction keeps the previous icon and
retries on a later scan. Old URLs remain valid, so the cache can grow over time.
Clearing both directories while Home Assistant is stopped removes this history
for all TVs.

## Missing icons

In **Developer Tools → States**, find the sensor for your TV and inspect the
app's `id`, `name`, and `icon` under `apps`. For a previously installed app,
check `cached_apps` too. Open the `icon` path on your Home Assistant server.
If the URL fails, check that the integration loaded and the PNG exists. If
`icon` is missing, check the logs for extraction errors.

## Compatibility and updates

Discovery requires an Android Debug Bridge config entry exposing
`runtime_data.aftv` and a TV that supports `cmd package query-activities`
or `pm query-activities`. Changes to Home Assistant's internal ADB connection
may affect compatibility.

After updating through HACS, restart Home Assistant and fully reload the
dashboard tab. The editor shows **Vibemote frontend <version>**. Keep the
same resource URL across updates.

## Build the bundle

From the repository root, run the following command.

```sh
python3 scripts/bundle.py --check --zip build/vibemote.zip
```

The archive contains `custom_components/vibemote_apps/` and the license.
Extract it into the Home Assistant configuration directory to install the
integration and dashboard card together.
