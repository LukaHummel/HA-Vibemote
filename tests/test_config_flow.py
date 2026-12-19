"""UI setup tests. Run with Home Assistant installed (see tests/README.md)."""

import importlib.util
import tempfile
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

HAS_HA = importlib.util.find_spec("homeassistant") is not None
if HAS_HA:
    from homeassistant.const import Platform
    from homeassistant.core import HomeAssistant
    from homeassistant.data_entry_flow import AbortFlow
    from homeassistant.exceptions import ConfigEntryNotReady

    from custom_components.vibemote_apps import (
        _async_options_updated,
        async_setup,
        async_setup_entry,
        async_unload_entry,
    )
    from custom_components.vibemote_apps.config_flow import (
        VibemoteConfigFlow,
        VibemoteOptionsFlow,
    )
    from custom_components.vibemote_apps.const import DOMAIN
    from custom_components.vibemote_apps.sensor import (
        SCAN_INTERVAL,
        VibemoteApps,
    )
    from custom_components.vibemote_apps.sensor import (
        async_setup_entry as setup_sensor,
    )


@unittest.skipUnless(HAS_HA, "Install Home Assistant to run setup-flow tests")
class SetupFlowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.hass = Mock()
        self.hass.config_entries.async_entries.return_value = []
        self.hass.config_entries.async_entry_for_domain_unique_id.return_value = None
        self.hass.config_entries.flow.async_progress_by_handler.return_value = []
        self.hass.states.get.return_value = SimpleNamespace(
            attributes={"friendly_name": "Living Room"}
        )
        self.registry = Mock()
        self.registry.entities = {
            "media_player.tv": SimpleNamespace(
                entity_id="media_player.tv", platform="androidtv", domain="media_player"
            ),
            "remote.tv": SimpleNamespace(
                entity_id="remote.tv", platform="androidtv", domain="remote"
            ),
            "media_player.other": SimpleNamespace(
                entity_id="media_player.other", platform="cast", domain="media_player"
            ),
        }
        self.registry_patch = patch(
            "homeassistant.helpers.entity_registry.async_get",
            return_value=self.registry,
        )
        self.registry_patch.start()
        self.addCleanup(self.registry_patch.stop)
        self.flow = VibemoteConfigFlow()
        self.flow.hass = self.hass
        self.flow.handler = DOMAIN
        self.flow.context = {"source": "user"}
        self.flow.flow_id = "setup-test"

    async def test_form_filters_to_adb_media_players_and_defaults_system_off(self):
        result = await self.flow.async_step_user()
        self.assertEqual(result["type"], "form")
        schema = result["data_schema"]
        validated = schema({"entity_id": "media_player.tv"})
        self.assertFalse(validated["include_system_apps"])
        selector = next(
            value for key, value in schema.schema.items() if key.schema == "entity_id"
        )
        self.assertEqual(selector.config["include_entities"], ["media_player.tv"])

    async def test_create_entry_and_prevent_duplicates(self):
        result = await self.flow.async_step_user({"entity_id": "media_player.tv"})
        self.assertEqual(result["type"], "create_entry")
        self.assertEqual(result["title"], "Living Room")
        self.assertFalse(result["data"]["include_system_apps"])
        self.hass.config_entries.async_entry_for_domain_unique_id.return_value = (
            SimpleNamespace(
                unique_id="media_player.tv", data={}, entry_id="existing", source="user"
            )
        )
        with self.assertRaises(AbortFlow) as aborted:
            await self.flow.async_step_user({"entity_id": "media_player.tv"})
        self.assertEqual(aborted.exception.reason, "already_configured")

    async def test_invalid_entity_stays_on_form(self):
        result = await self.flow.async_step_user({"entity_id": "media_player.other"})
        self.assertEqual(result["errors"], {"entity_id": "invalid_entity"})

    async def test_missing_adb_integration_has_actionable_abort(self):
        self.registry.entities = {}
        result = await self.flow.async_step_user()
        self.assertEqual(result["reason"], "no_adb_entities")

    async def test_yaml_import_creates_one_entry_with_filter_setting(self):
        self.flow.context = {"source": "import"}
        result = await self.flow.async_step_import(
            {"entity_id": "media_player.tv", "include_system_apps": True}
        )
        self.assertTrue(result["data"]["include_system_apps"])

    async def test_options_can_change_system_filter(self):
        flow = VibemoteOptionsFlow()
        flow.hass = self.hass
        flow.handler = "existing"
        flow.flow_id = "options-test"
        self.hass.config_entries.async_get_known_entry.return_value = SimpleNamespace(
            data={"include_system_apps": False}, options={"include_system_apps": True}
        )
        form = await flow.async_step_init()
        self.assertTrue(form["data_schema"]({})["include_system_apps"])
        result = await flow.async_step_init({"include_system_apps": False})
        self.assertEqual(result["data"], {"include_system_apps": False})

    async def test_entry_setup_reload_and_unload(self):
        entry = Mock(data={"entity_id": "media_player.tv"})
        self.registry.async_get.return_value = SimpleNamespace(config_entry_id="adb")
        self.hass.config_entries.async_get_entry.return_value = SimpleNamespace(
            domain="androidtv", runtime_data=SimpleNamespace(aftv=object())
        )
        self.hass.config_entries.async_forward_entry_setups = AsyncMock()
        self.hass.config_entries.async_unload_platforms = AsyncMock(return_value=True)
        self.hass.config_entries.async_reload = AsyncMock()
        self.assertTrue(await async_setup_entry(self.hass, entry))
        self.hass.config_entries.async_forward_entry_setups.assert_awaited_once_with(
            entry, [Platform.SENSOR]
        )
        entry.add_update_listener.assert_called_once()
        await _async_options_updated(self.hass, entry)
        self.hass.config_entries.async_reload.assert_awaited_once_with(entry.entry_id)
        self.assertTrue(await async_unload_entry(self.hass, entry))
        self.hass.config_entries.async_unload_platforms.assert_awaited_once_with(
            entry, [Platform.SENSOR]
        )

    async def test_setup_retries_if_adb_runtime_not_ready(self):
        entry = Mock(data={"entity_id": "media_player.tv"})
        self.registry.async_get.return_value = None
        with self.assertRaises(ConfigEntryNotReady):
            await async_setup_entry(self.hass, entry)

    async def test_offline_adb_runtime_still_loads_cached_sensor(self):
        entry = Mock(data={"entity_id": "media_player.tv"})
        self.registry.async_get.return_value = SimpleNamespace(config_entry_id="adb")
        self.hass.config_entries.async_get_entry.return_value = SimpleNamespace(
            domain="androidtv", runtime_data=None
        )
        self.hass.config_entries.async_forward_entry_setups = AsyncMock()
        self.assertTrue(await async_setup_entry(self.hass, entry))
        self.hass.config_entries.async_forward_entry_setups.assert_awaited_once_with(
            entry, [Platform.SENSOR]
        )

    async def test_sensor_setup_uses_options_over_imported_data(self):
        entry = SimpleNamespace(
            data={"entity_id": "media_player.tv", "include_system_apps": False},
            options={"include_system_apps": True},
        )
        with patch("custom_components.vibemote_apps.sensor.VibemoteApps") as sensor:
            add_entities = Mock()
            await setup_sensor(self.hass, entry, add_entities)
            sensor.assert_called_once_with(self.hass, "media_player.tv", True)
            add_entities.assert_called_once_with([sensor.return_value], True)

    async def test_ui_only_setup_registers_frontend_and_icon_routes(self):
        self.hass.config.path.side_effect = lambda *parts: "/config/" + "/".join(parts)
        self.hass.async_add_executor_job = AsyncMock()
        self.hass.http.async_register_static_paths = AsyncMock()
        self.assertTrue(await async_setup(self.hass, {}))
        routes = self.hass.http.async_register_static_paths.call_args.args[0]
        self.assertEqual(
            {route.url_path for route in routes},
            {"/vibemote/frontend", "/vibemote/icons"},
        )


@unittest.skipUnless(HAS_HA, "Install Home Assistant to run sensor lifecycle tests")
class SensorLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.hass = Mock()
        self.hass.config.path.side_effect = lambda *parts: "/config/" + "/".join(parts)
        self.sensor = VibemoteApps(self.hass, "media_player.tv", False)
        self.sensor.async_schedule_update_ha_state = Mock()
        self.sensor.async_write_ha_state = Mock()
        self.device = SimpleNamespace(available=True)
        self.adb_entry = SimpleNamespace(
            domain="androidtv", runtime_data=SimpleNamespace(aftv=self.device)
        )
        self.hass.config_entries.async_get_entry.return_value = self.adb_entry
        self.registry = Mock()
        self.registry.async_get.return_value = SimpleNamespace(config_entry_id="adb")
        registry_patch = patch(
            "homeassistant.helpers.entity_registry.async_get",
            return_value=self.registry,
        )
        registry_patch.start()
        self.addCleanup(registry_patch.stop)
        self.sensor.catalog.read_cache = AsyncMock(return_value=([], []))
        self.sensor.catalog.scan = AsyncMock(
            return_value=[{"id": "com.example.app", "name": "Example"}]
        )

    async def test_dashboard_state_keeps_icons_on_disconnect_and_offline_restart(self):
        # Exercise HA's actual state writer. Reading extra_state_attributes
        # directly misses attributes that HA strips from unavailable entities.
        hass = HomeAssistant(self.enterContext(tempfile.TemporaryDirectory()))
        self.addCleanup(hass.import_executor.shutdown)
        hass.config_entries = self.hass.config_entries
        cached = [
            {
                "id": "com.example.app",
                "name": "Example",
                "icon": "/vibemote/icons/cached.png",
            }
        ]

        def make_sensor():
            sensor = VibemoteApps(hass, "media_player.tv", False)
            sensor.entity_id = "sensor.vibemote_apps_tv"
            sensor.platform = Mock()
            sensor.catalog.read_cache = AsyncMock(return_value=(cached, cached))
            sensor.catalog.scan = AsyncMock(return_value=cached)
            return sensor

        sensor = make_sensor()
        await sensor.async_update()
        sensor.async_write_ha_state()
        self.assertEqual(hass.states.get(sensor.entity_id).state, "1")
        self.device.available = False
        sensor._async_source_changed(SimpleNamespace(data={"new_state": None}))

        def check_offline():
            state = hass.states.get(sensor.entity_id)
            self.assertEqual(state.attributes.get("vibemote_entity"), "media_player.tv")
            self.assertEqual(state.attributes["apps"], cached)
            self.assertEqual(state.attributes["cached_apps"], cached)
            self.assertEqual(state.state, "unknown")

        check_offline()
        hass.states.async_remove(sensor.entity_id)
        sensor = make_sensor()
        await sensor.async_update()
        sensor.async_write_ha_state()
        check_offline()
        sensor.catalog.scan.assert_not_awaited()
        self.device.available = True
        await sensor.async_update()
        sensor.async_write_ha_state()
        self.assertEqual(hass.states.get(sensor.entity_id).state, "1")

    def source_changed(self, old, new):
        self.sensor._async_source_changed(
            SimpleNamespace(
                data={
                    "old_state": SimpleNamespace(state=old) if old else None,
                    "new_state": SimpleNamespace(state=new) if new else None,
                }
            )
        )

    async def test_offline_startup_refreshes_on_adb_recovery(self):
        self.device.available = False
        await self.sensor.async_update()
        self.assertIsNone(self.sensor.native_value)
        self.sensor.catalog.scan.assert_not_awaited()
        self.device.available = True
        self.source_changed("unavailable", "idle")
        self.sensor.async_schedule_update_ha_state.assert_called_once_with(
            force_refresh=True
        )
        await self.sensor.async_update()
        self.assertEqual(self.sensor.native_value, 1)
        self.assertEqual(
            self.sensor.extra_state_attributes["vibemote_entity"], "media_player.tv"
        )

    async def test_playback_updates_do_not_trigger_scans(self):
        for old, new in (("idle", "playing"), ("playing", "paused"), ("off", "idle")):
            self.source_changed(old, new)
        self.sensor.async_schedule_update_ha_state.assert_not_called()

    async def test_unavailable_source_clears_live_count_and_preserves_metadata(self):
        await self.sensor.async_update()
        apps = self.sensor.extra_state_attributes["apps"]
        self.source_changed("idle", "unavailable")
        self.assertIsNone(self.sensor.native_value)
        self.assertIs(self.sensor.extra_state_attributes["apps"], apps)
        self.sensor.async_write_ha_state.assert_called_once()
        self.source_changed("unavailable", "off")
        self.sensor.async_schedule_update_ha_state.assert_called_once_with(
            force_refresh=True
        )

    async def test_unknown_or_removed_source_can_recover(self):
        for old in (None, "unknown"):
            self.sensor.async_schedule_update_ha_state.reset_mock()
            self.source_changed(old, "idle")
            self.sensor.async_schedule_update_ha_state.assert_called_once_with(
                force_refresh=True
            )
        self.source_changed("idle", None)
        self.assertIsNone(self.sensor.native_value)

    async def test_listener_is_removed_on_unload_and_closes_startup_race(self):
        self.hass.states.get.return_value = SimpleNamespace(state="idle")
        unsubscribe = Mock()
        with (
            patch(
                "custom_components.vibemote_apps.sensor.async_track_state_change_event",
                return_value=unsubscribe,
            ) as track,
            patch.object(self.sensor, "async_on_remove") as on_remove,
        ):
            await self.sensor.async_added_to_hass()
        track.assert_called_once_with(
            self.hass, ["media_player.tv"], self.sensor._async_source_changed
        )
        self.sensor.async_schedule_update_ha_state.assert_called_once_with(
            force_refresh=True
        )
        on_remove.assert_called_once_with(unsubscribe)
        on_remove.call_args.args[0]()
        unsubscribe.assert_called_once()

    async def test_periodic_and_manual_updates_publish_changed_app_lists(self):
        self.assertEqual(SCAN_INTERVAL, timedelta(minutes=5))
        await self.sensor.async_update()
        replacement = [{"id": "com.example.new", "name": "New app"}]
        self.sensor.catalog.scan.return_value = replacement
        await self.sensor.async_update()
        self.assertIs(self.sensor.extra_state_attributes["apps"], replacement)
        self.sensor.catalog.scan.assert_awaited_with(self.device, False)

    async def test_scan_failure_recovers_on_next_refresh(self):
        await self.sensor.async_update()
        self.sensor.catalog.scan.side_effect = RuntimeError("offline")
        with self.assertLogs("custom_components.vibemote_apps.sensor", level="WARNING"):
            await self.sensor.async_update()
        self.assertIsNone(self.sensor.native_value)
        self.assertEqual(
            self.sensor.extra_state_attributes["apps"][0]["name"], "Example"
        )
        self.sensor.catalog.scan.side_effect = None
        await self.sensor.async_update()
        self.assertEqual(self.sensor.native_value, 1)

    async def test_disconnect_during_scan_preserves_previous_apps(self):
        await self.sensor.async_update()
        apps = self.sensor.extra_state_attributes["apps"]

        async def disconnect(*args):
            self.device.available = False
            return []

        self.sensor.catalog.scan.side_effect = disconnect
        await self.sensor.async_update()
        self.assertIsNone(self.sensor.native_value)
        self.assertIs(self.sensor.extra_state_attributes["apps"], apps)
