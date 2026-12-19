const VibemoteFrontendVersion = '0.3.0';

import {LitElement, html, css, unsafeHTML, styleMap, repeat, keyed} from './lit/lit-all.min.js';
import {drawAdaptiveIcon, remoteLuminance} from './adaptive-icons.js';
import {launcherData} from "./launcher-buttons.js";
import {rosettaStone} from './language-translations.js';
import {devices} from './supported-devices.js';
import {remoteStyles} from './remote-styles.js';
import {appCatalogState, deviceApps, savedDeviceApps, resolveDeviceApp, decodeSource} from './app-catalog.js';
import {remoteDimensions, calculateLayoutCellHeight, calculateLayoutCellWidth, calculateMasonryViewHeight, unscrolledTop} from './remote-layouts.js';

console.info(`HA-Vibemote ${VibemoteFrontendVersion} • https://github.com/LukaHummel/HA-Vibemote`);

const fireEvent = (node, type, detail, options) => {
  options = options || {};
  detail = detail === null || detail === undefined ? {} : detail;
  const event = new Event(type, {
    bubbles: options.bubbles === undefined ? true : options.bubbles,
    cancelable: Boolean(options.cancelable),
    composed: options.composed === undefined ? true : options.composed
  });
  event.detail = detail;
  node.dispatchEvent(event);
  return event;
}


// Process the imported data
const devicemap = new Map(Object.entries(devices));
const baseAppMap = new Map(Object.entries(launcherData));
const appMapCache = new WeakMap();
const translationmap = new Map(Object.entries(rosettaStone));


// Set the max number of app launcher buttons for each remote style
const appButtonMax = { "AF4":  6, "AF5":  6, "AF6":  6, "AFJTV": 6, "AFXF2": 6, "AR1": 10, "AR2":   8, "AR3":  8,
                       "CC1":  8, "CC2":  8, "CC3":  8, "NS2":   6, "ON1":   8, "ON2":  8, "RVRP": 10, "RHR": 10,
                       "RTR":  8, "RWR": 10, "RVR": 10, "RSR":  10, "XM1":  10, "XM2": 10, "HO1":   6, "HO2":  8,
                       "HO3":  6, "HO4":  6, "AL1": baseAppMap.size,  "AL2": baseAppMap.size,};


// Keep malformed slot indices from creating unbounded DOM. Preserve the legacy
// maximum while rendering only configured positions (plus an editor spare).
function launcherSlotCount(config, spare = 0) {
  const last = Object.entries(config).reduce((max, [key, value]) => {
    const match = /^app_launch_(\d+)$/.exec(key);
    return match && value ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return Math.min(appButtonMax.AL1, Math.max(6, last + spare));
}

// Device definitions are static: index them once rather than traversing the
// complete catalog for every attribute in every render and button press.
const deviceAttributes = new Map();
for (const family of Object.values(devices)) {
  for (const [category, entries] of Object.entries(family)) {
    if (category !== 'meta') {
      for (const [id, attributes] of Object.entries(entries)) {
        deviceAttributes.set(id, attributes);
      }
    }
  }
}

function deviceAttributeQuery(deviceAttribute, configvar) {
  const override = configvar[deviceAttribute + '_override'];
  if (override && override !== 'none') return override;
  const attributes = deviceAttributes.get(configvar.device_type);
  return attributes ? String(attributes[deviceAttribute]) : '';
}

function truncate(str, length) {
  return String(str).slice(0, length);
}


function handlehdmi(appmap, config, inputs = 0) {
  if( inputs > 0 ) {
    for (let i = 1; i <= inputs; i++) {
      var configitem = "hdmi_"+i;
      var inputname = "HDMI "+i;
      var friendlyname = "HDMI "+i;
      if (config[configitem]) {
        inputname = truncate(config[configitem], 8);
        friendlyname = 'HDMI '+i+' - '+inputname;
      }
      if( config.device_type == 'fire_tv_cube_third_gen') {
        appmap.set(configitem, {"button": inputname, "friendlyName": friendlyname, "androidName": "", "adbLaunchCommand": "adb shell am start -n com.amazon.tv.inputpreference.service/com.amazon.tv.inputpreference.player.InputChooserActivity"});
        return;
      }
      if (config.device_family == "roku") {
        appmap.set(configitem, {"button": inputname, "friendlyName": friendlyname, "appName": "HDMI "+i, "remoteCommand": '{"command": "input_hdmi'+i+'", "num_repeats": 1, "hold_secs": 0}'});
      }
      else {
        appmap.set(configitem, {"button": inputname, "friendlyName": friendlyname, "androidName": "", "adbLaunchCommand": "HDMI"+i});
      }
    }
  }
}


function handlecustomlaunchers(appmap, config) {
  const configured = config.custom_launchers;
  if (!configured) return;
  const launchers = Array.isArray(configured) ? configured : [configured];
  launchers.forEach((launcher, index) => {
    if (!launcher || typeof launcher !== 'object') return;
    const fallback = 'customlauncher ' + (index + 1);
    const name = String(launcher.friendly_name || launcher.label || fallback);
    const label = String(launcher.label || launcher.friendly_name || fallback);
    const styles = { color: launcher.color, background: launcher.background };
    const background = html`<div class="customLauncherBackground" style=${styleMap(styles)}></div>`;
    const face = launcher.image_path
      ? html`<img src=${launcher.image_path} alt=${label} class="customLauncherImg">`
      : launcher.icon
        ? html`<ha-icon icon=${launcher.icon} class="customLauncherIcon" style=${styleMap(styles)}></ha-icon>`
        : html`<div class="customLauncherTxt" style=${styleMap(styles)}>${truncate(label, 10)}</div>`;
    appmap.set('customlauncher ' + name, {
      button: html`${background}${face}`,
      friendlyName: 'Custom: ' + name,
      script: launcher.script,
      data: launcher.data,
    });
  });
}

// Static bundled SVGs are trusted markup; user-defined launchers use Lit values.
function renderLauncherFace(face) {
  return typeof face === 'string' ? unsafeHTML(face) : face;
}

function iconSetting(config, id, key) {
  const override = config.icon_overrides?.[id]?.[key];
  return typeof override === 'boolean' ? override : config[key] === true;
}

// The same bitmap can be shown on multiple cards with different contrast.
const iconBackgrounds = new WeakMap();

function updateAppIcon(event) {
  displayAppIcon(event.currentTarget, event.type === 'load', this._iconBackground);
}

function displayAppIcon(image, loaded, background) {
  const button = image.parentElement;
  if (!button) return; // A pending load can finish after the slot changes.
  const label = button.querySelector('.deviceAppName');
  const canvas = button.querySelector('canvas');
  label.hidden = loaded;
  if (canvas) {
    const contrast = button.hasAttribute('data-contrast') ? background : undefined;
    iconBackgrounds.set(image, contrast);
    canvas.hidden = !loaded || !drawAdaptiveIcon(image, canvas, contrast);
    if (canvas.hidden) canvas.width = 0;
  }
  image.hidden = !loaded || canvas?.hidden === false;
}

function renderAppIcon(url, name, adaptive) {
  if (!url) return html`<span class="deviceAppName">${name}</span>`;
  // A new URL or mode needs a fresh load, even if the old image already
  // decoded. Other updates (including active app changes) reuse the result.
  return keyed(`${adaptive}:${url}`, html`
    <img class="deviceAppIcon" src=${url} alt="" @load=${updateAppIcon} @error=${updateAppIcon}>
    <span class="deviceAppName" hidden>${name}</span>
    ${adaptive ? html`<canvas class="deviceAppIcon" hidden aria-hidden="true"></canvas>` : ''}
  `);
}

function handleAVInputs(appmap, config, avInputs = 0) {
    if (avInputs > 0 && config.device_family == "roku") {
        appmap.set("av1_input", {"button": "AV", "friendlyName": "AV Input", "remoteCommand": '{"command": "input_av1", "num_repeats": 1, "hold_secs": 0}'});
    }
}

function handleTunerInputs(appmap, config, tunerInput) {
    if (config.device_family == "roku" && (tunerInput == true || tunerInput == 'true')) {
        appmap.set("tuner_input", {"button": "TV Tuner", "friendlyName": "TV Tuner", "remoteCommand": '{"command": "input_tuner", "num_repeats": 1, "hold_secs": 0}'});
        //appmap.set("roku-tv-channel", {"button": "Channel", "friendlyName": "Function: Input TV Channel"});
        return;
    }
    if (config.device_family == "amazon-fire" && (tunerInput == true || tunerInput == 'true')) {
        appmap.set("tuner_input", {"button": '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="650" height="200" viewBox="0 0 650 200" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><g stroke="none" fill="#fff" fill-rule="nonzero"><path d="M24.387 146.275l9.642 11.491c.643.766 2.694 1.655 4.226.37l45.963-38.567h0c1.286 1.532 3.46 1.013 4.226.37l17.619-14.784 9.862.863c.766-.643 2.175-.52 2.175-.52l7.66-6.428.643.766c1.286 1.532 2.694 1.655 4.226.37l19.917-16.712c1.532-1.286 1.655-2.694.37-4.226l-10.285-12.257 17.619-14.784c1.532-1.286 3.187-3.98 2.668-6.155s-2.448-4.473-4.5-5.362c-2.694-1.655-5.635-.493-7.167.793l-17.619 14.784-10.285-12.257c-1.286-1.532-2.694-1.655-4.226-.37L97.205 60.37c-1.532 1.286-1.655 2.694-.37 4.226l1.286 1.532-7.66 6.428-1.532 1.286-.863 9.862-17.619 14.784c-.766.643-1.655 2.694-.37 4.226l.643.766-45.963 38.567c-1.532 1.286-1.655 2.694-.37 4.226zm76.288-44.432l-13.789 11.57-10.285-12.257 13.789-11.57zm-64.744 50.41l-5.785-6.894 44.431-37.282 5.785 6.894zm92.375-57.93l-3.214-3.83 16.087-13.499 3.214 3.83zM117.378 81.3l16.087-13.499 3.857 4.596-16.087 13.499zm-7.713-9.193l16.087-13.499 3.857 4.596-16.087 13.499zm43.445-26.011c.766-.643.766-.643 1.409.123s.643.766-.123 1.409l-17.619 14.784-1.286-1.532zm-34.428 4.086l3.857 4.596-16.087 13.499-3.857-4.596zm-16.703 20.543l19.926 23.747-6.894 5.785-8.453-.74L93.7 84.197l1.382-7.687zM249 141l-9-22h-35l-8 22h-12l33-85h9l33 85h-11zm-26-71l-15 40h29l-14-40z"/><use xlink:href="#oVi3"/><path d="M340 63h10v15h12v9h-12v39q0 4 2 6 2 2 5 2 2 0 6-1v9q-5 1-9 1-7 0-11-4-3-5-3-13V87h-12v-9h12V63zm62 80q-13 0-21-9-8-8-8-22v-2q0-10 4-17 3-8 10-12 6-4 14-4 12 0 19 8 7 8 7 23v5h-43q0 9 5 15 6 6 14 6 5 0 9-2 4-3 7-7l7 5q-8 13-24 13zm-1-57q-7 0-11 5-5 4-6 13h32v-1q-1-8-5-13-3-4-10-4z"/><use xlink:href="#oVi3" x="169"/><use xlink:href="#oVi3" x="235"/><path d="M621 142h-11q-1-2-2-7-7 8-18 8-9 0-15-6-6-5-6-13 0-10 8-15 7-6 21-6h10v-5q0-6-3-9-4-3-10-3-6 0-10 3-4 3-4 7h-11q0-5 4-9 3-5 9-7 6-3 12-3 11 0 18 5 6 6 6 16v29q0 8 2 14v1zm-29-9q5 0 10-2 4-3 6-7v-13h-8q-20 0-20 11 0 6 3 8 4 3 9 3z"/></g><defs ><path id="oVi3" d="M270 78h10l1 8q7-9 19-9 20 0 20 23v42h-11v-42q0-7-3-11-3-3-10-3-5 0-9 3-4 3-6 7v46h-11V78z"/></defs></svg>',
                                   "friendlyName": "Antenna",
                                   "androidName": "com.amazon.tv.livetv",
                                   "adbLaunchCommand": "adb shell input keyevent KEYCODE_TV"}
                  );
    }
}


// Config objects are replaced on edits. Weak caching keeps separate cards and
// the editor isolated and releases their catalogs when configs are discarded.
function getAppMap(config, forCommands = false) {
    let cached = appMapCache.get(config);
    if (!cached) {
      cached = {};
      appMapCache.set(config, cached);
    }
    const mode = forCommands ? 'commands' : 'display';
    if (!cached[mode]) {
      const appmap = new Map(baseAppMap);
      handlehdmi(appmap, config, forCommands ? 4 : deviceAttributeQuery('hdmiInputs', config));
      handlecustomlaunchers(appmap, config);
      handleAVInputs(appmap, config, forCommands ? 1 : deviceAttributeQuery('avInputs', config));
      handleTunerInputs(appmap, config, forCommands ? true : deviceAttributeQuery('tuner', config));
      cached[mode] = appmap;
    }
    return cached[mode];
}


class VibemoteCard extends LitElement {

  // Create and return an editor element
  static getConfigElement() {
    return document.createElement("vibemote-card-editor");
  }

  static get properties() {
    return {
      hass: {},
      _config: {},
    };
  }

  shouldUpdate(changedProps) {
    if (changedProps.has('_config') || !changedProps.has('hass')) return true;
    const previous = changedProps.get('hass');
    if (!previous || !this.hass || !this._config) return true;
    if (previous.config?.language !== this.hass.config?.language) return true;
    if (this._iconBackground !== undefined && (previous.themes !== this.hass.themes ||
        previous.selectedTheme !== this.hass.selectedTheme)) return true;
    if (appCatalogState(previous, this._config) !== appCatalogState(this.hass, this._config)) return true;
    // The remote only displays state from these entities. Service handlers still
    // read the latest hass even when an unrelated update does not render.
    return [this._config.entity, this._config.android_tv_remote_entity]
      .some(id => id && previous.states[id] !== this.hass.states[id]);
  }

  constructor() {
    super();
    this._scheduleViewportScale = () => {
      if (!this.isConnected || this._scaleFrame) return;
      this._scaleFrame = requestAnimationFrame(() => {
        this._scaleFrame = undefined;
        this._updateViewportScale();
      });
    };
  }

  get _viewportScaling() {
    return ['viewport-height', 'viewport-width'].includes(this._config?.scale_mode);
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('resize', this._scheduleViewportScale);
    window.visualViewport?.addEventListener('resize', this._scheduleViewportScale);
    // Lit may reuse its rendered DOM without an update after reconnection.
    this.updateComplete.then(() => {
      if (this.isConnected) this.updated();
    });
    this._scheduleViewportScale();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._cancelButtonInteraction();
    window.removeEventListener('resize', this._scheduleViewportScale);
    window.visualViewport?.removeEventListener('resize', this._scheduleViewportScale);
    this._scaleObserver?.disconnect();
    this._scaleObserver = undefined;
    this._scaleContent = undefined;
    this._dashboardView = undefined;
    this._dashboardHeader = undefined;
    cancelAnimationFrame(this._scaleFrame);
    this._scaleFrame = undefined;
  }

  updated() {
    const contrastButton = this.renderRoot.querySelector('[data-contrast]');
    if (contrastButton || this._iconBackground !== undefined) {
      this._iconBackground = remoteLuminance(contrastButton);
      // A single app can switch contrast without the skin changing.
      for (const image of this.renderRoot.querySelectorAll('[data-adaptive] img.deviceAppIcon')) {
        const background = image.parentElement.hasAttribute('data-contrast') ? this._iconBackground : undefined;
        if (image.complete && image.naturalWidth && iconBackgrounds.get(image) !== background) {
          displayAppIcon(image, true, background);
        }
      }
    }
    const content = this.renderRoot.querySelector('.viewport-scale-content');
    if (content !== this._scaleContent) {
      this._scaleObserver?.disconnect();
      this._scaleContent = content;
      this._dashboardView = undefined;
      this._dashboardHeader = undefined;
      if (content) {
        this._scaleObserver = new ResizeObserver(this._scheduleViewportScale);
        this._scaleObserver.observe(content);
        // Cross shadow roots to find this card's dashboard, not another view
        // or a card-sized column whose dimensions depend on the scaled card.
        let ancestor = this;
        while (ancestor) {
          if (ancestor.localName === 'hui-root') {
            this._dashboardView = ancestor.shadowRoot?.querySelector('#view');
            this._dashboardHeader = ancestor.shadowRoot?.querySelector('.header');
            break;
          }
          ancestor = ancestor.parentElement || ancestor.getRootNode().host;
        }
        if (this._dashboardView) this._scaleObserver.observe(this._dashboardView);
        if (this._dashboardHeader) this._scaleObserver.observe(this._dashboardHeader);
      }
    }
    if (content) this._scheduleViewportScale();
  }

  _visibleDashboardSize() {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    // innerWidth/Height remain useful fallbacks outside Home Assistant.
    const right = left + Math.min(window.innerWidth, viewport?.width || window.innerWidth);
    const bottom = top + Math.min(window.innerHeight, viewport?.height || window.innerHeight);
    const view = this._dashboardView;
    if (!view) return { width: right - left, height: bottom - top };
    const bounds = view.getBoundingClientRect();
    const style = getComputedStyle(view);
    const padding = side => parseFloat(style[side]) || 0;
    const headerBottom = this._dashboardHeader?.getBoundingClientRect().bottom || top;
    const contentTop = Math.max(top, headerBottom, unscrolledTop(view) + padding('paddingTop'));
    const contentBottom = bottom - padding('paddingBottom');
    return {
      top: contentTop,
      bottom: contentBottom,
      width: Math.max(0, Math.min(right, bounds.right - padding('paddingRight')) -
        Math.max(left, bounds.left + padding('paddingLeft'))),
      // View height can grow with the remote. Use the visible screen's bottom
      // to avoid feeding the card's own height back into its scale calculation.
      height: Math.max(0, contentBottom - contentTop),
    };
  }

  _updateViewportScale() {
    const content = this._scaleContent;
    if (!this._viewportScaling || !content) return;
    // Measure the complete remote, including optional names and launcher rows.
    // Computed dimensions exclude the transform, avoiding resize feedback loops.
    const style = getComputedStyle(content);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    const byHeight = this._config.scale_mode === 'viewport-height';
    const dashboard = this._visibleDashboardSize();
    const frame = content.parentElement.parentElement;
    // A header can overlay the view instead of having matching top padding.
    // Reserve that clearance in normal flow, and subtract any space already
    // used above the card. Never use the frame's growing height as an input.
    const frameTop = this._dashboardView ? unscrolledTop(frame) : 0;
    const topClearance = this._dashboardView ? Math.max(0, dashboard.top - frameTop) : 0;
    const availableHeight = this._dashboardView ?
      Math.max(0, dashboard.bottom - Math.max(dashboard.top, frameTop)) : dashboard.height;
    const viewport = byHeight ? availableHeight : dashboard.width;
    const percentage = parseFloat(this._config.scale) || 100;
    const requestedFactor = viewport * percentage / 100 / (byHeight ? height : width);
    // At normal percentages the complete remote must fit below the header,
    // even when filling its selected dimension would overflow the other one.
    // Explicit oversizing above 100% retains the scrollable layout.
    const otherFactor = byHeight ? dashboard.width / width : availableHeight / height;
    const factor = percentage <= 100 ? Math.min(requestedFactor, otherFactor) : requestedFactor;
    if (!(width > 0 && height > 0 && factor > 0 && Number.isFinite(factor))) return;
    this._scaledSize = { width: width * factor, height: height * factor };
    content.style.transform = `scale(${factor})`;
    const container = content.parentElement;
    container.style.width = `${this._scaledSize.width}px`;
    container.style.height = `${this._scaledSize.height}px`;
    frame.style.paddingTop = `${topClearance}px`;
    frame.style.minHeight = `${availableHeight}px`;
    this._scaleLayoutHeight = topClearance + Math.max(availableHeight, this._scaledSize.height);
  }

  // Sets a default card size (height) for masonry dashboard type
  getCardSize(){
    if (this._viewportScaling && this._scaledSize) {
      return calculateMasonryViewHeight(this._scaleLayoutHeight, 100);
    }
    const dimensions = remoteDimensions[deviceAttributeQuery('defaultRemoteStyle', this._config)];
    if (dimensions) return calculateMasonryViewHeight(dimensions[1], this._config.scale || 100);
  }

  // Announces a default grid size for new experimental sections dashboard type
  getLayoutOptions() {
    if (this._viewportScaling && this._scaledSize) {
      return {
        grid_rows: calculateLayoutCellHeight(this._scaleLayoutHeight, 100),
        grid_columns: calculateLayoutCellWidth(this._scaledSize.width, 100),
      };
    }
    const dimensions = remoteDimensions[deviceAttributeQuery('defaultRemoteStyle', this._config)];
    if (!dimensions) return {};
    const [width, height] = dimensions;
    const scale = this._config.scale || 100;
    return {
      grid_rows: calculateLayoutCellHeight(height, scale),
      grid_columns: calculateLayoutCellWidth(width, scale),
    };
  }

  // Prefer existing media players; remote entities are not valid card entities.
  static getStubConfig(hass) {
    const entities = Object.entries(hass.entities || {}).filter(([id]) =>
      id.startsWith('media_player.') && hass.states?.[id]);
    const defaults = [
      ['androidtv', 'amazon-fire', 'fire_tv_4_series'],
      ['apple_tv', 'apple-tv', 'appletv-4k-gen2'],
      ['roku', 'roku', 'roku-ultra-2020'],
    ];
    for (const [platform, family, model] of defaults) {
      const match = entities.find(([, entity]) => entity.platform === platform);
      if (match) return { entity: match[0], device_family: family, device_type: model, compatibility_mode: 'default' };
    }
    return { entity: '', device_family: 'amazon-fire', device_type: 'fire_tv_4_series', compatibility_mode: 'default' };
  }

  setConfig(config) {
    if (!config.entity) {
     throw new Error("entity must be defined. You need to define an Apple TV, Chromecast, Fire TV, NVIDIA Shield, onn., Roku, Xiaomi Mi, or any other media_player entity");
    }
    if (config.scale_mode && !['fixed', 'viewport-height', 'viewport-width'].includes(config.scale_mode)) {
      throw new Error('scale_mode must be fixed, viewport-height, or viewport-width');
    }
    this._cancelButtonInteraction();
    this._scaledSize = undefined;
    this._config = config;
  }

  static styles = remoteStyles;

    getState() {
      if(this._config.device_family === 'none' || this._config.entity === 'none') { return; }
      if(this._config.android_tv_remote_entity == '' || typeof this._config.android_tv_remote_entity == 'undefined' || this._config.device_family == 'amazon-fire' ) {
        return this.hass.states[this._config.entity];
      }
      else {
        return this.hass.states[this._config.android_tv_remote_entity];
      }
    }

    getOpenAppID() {
      if(this._config.device_family === 'none' || this._config.entity === 'none') { return; }
      else if(this._config.device_family == 'roku') {
        return this.hass.states[this._config.entity]?.attributes.app_name;
      }
      else if(this._config.android_tv_remote_entity == '' || typeof this._config.android_tv_remote_entity == 'undefined' || this._config.device_family == 'amazon-fire' ) {
        return this.hass.states[this._config.entity]?.attributes.app_id;
      }
      else {
        if(this.getState()?.state == 'on') {
          return this.hass.states[this._config.android_tv_remote_entity]?.attributes.current_activity;
        }
      }
    }

  createRenderRoot() {
    const root = super.createRenderRoot();
    // This section prevents unwanted scrolling on iOS devices when double clicking in a Sections view #508
    root.addEventListener(
      'dblclick',
      (e) => (e.preventDefault())
    );
    return root;
  }


  render() {
    const remote = this.renderRemote();
    if (!this._viewportScaling) return html`${this.renderEntityStatus()}${remote}`;
    return this.renderScaledRemote(remote);
  }

  renderScaledRemote(remote) {
    return html`
      ${this.renderEntityStatus()}
      <div class="viewport-scale-frame">
        <div class="viewport-scale-container">
          <div class="viewport-scale-content">${remote}</div>
        </div>
      </div>
    `;
  }

  renderEntityStatus() {
    if (!this.hass || !this._config) return html``;
    const ids = [...new Set([this._config.entity, this._config.android_tv_remote_entity])]
      .filter(id => id && id !== 'none');
    const unavailable = ids.filter(id => {
      const state = this.hass.states[id]?.state;
      return !state || state === 'unavailable' || state === 'unknown';
    });
    if (!unavailable.length) return html``;
    const labels = unavailable.map(id => id.startsWith('remote.') ? 'Remote' :
      ['amazon-fire', 'chromecast', 'homatics', 'nvidia-shield', 'onn', 'xiaomi'].includes(this._config.device_family) ? 'ADB' : 'Device');
    return html`<div class="entity-status" role="status" title=${unavailable.join(', ')}>
      ⚠ ${[...new Set(labels)].join(' / ')} unavailable
    </div>`;
  }

  renderRemote() {
    if (!this.hass || !this._config) {
      return html``;
    }

    const stateObj = this.hass.states[this._config.entity];
    // The local catalog can load before the ADB media player at startup.
    if (!stateObj && this._config.entity != 'none' && !appCatalogState(this.hass, this._config)) {
      return html` <ha-card>Unknown entity: ${this._config.entity}</ha-card> `;
    }
    const entityId = this._config.entity;
    const state = this.getState();
    const stateStr = state ? state.state : 'off';
    const appId = this.getOpenAppID();
    const deviceType = this._config.device_type;
    const scale = this._viewportScaling ? 1 : (parseInt(this._config.scale) || 100)/100;
    const launcherOffset = Number.parseFloat(this._config.app_launcher_relative_size);
    const launcherscale = scale + (Number.isFinite(launcherOffset) ? launcherOffset / 100 : 0);
    const overrides = this._config.button_overrides;
    var buttonHidingCss = '';
    if(overrides && typeof overrides === 'object') {
      for (let [key, value] of Object.entries(overrides)) {
        if(value && typeof value === 'object') {
          for (let [action, actionvalue] of Object.entries(value)) {
            if(action == 'hidden' && actionvalue == true) {
              buttonHidingCss += '#'+key+' { opacity: 0; pointer-events: none; } ';
            }
          }
        }
      }
    }
    var AppLaunchButtonFilterCssValue = 'grayscale(25%) brightness(58%)';
    if(this._config.device_family == 'apple-tv') {
      AppLaunchButtonFilterCssValue = 'grayscale(0%) brightness(100%)';
    }
    else if (['onn', 'homatics'].includes(this._config.device_family) || ['ON1', 'ON2', 'HO1', 'HO2', 'HO3', 'HO4'].includes(this._config.defaultRemoteStyle_override)) {
      AppLaunchButtonFilterCssValue = 'grayscale(25%) brightness(80%)';
    }
    var guiEditorDirection = this.hass.config.language == 'he' ? 'rtl' : 'ltr';
    const devicenamecolor = this._config.visible_name_text_color || '#000000';
    var backgroundInherit = '';
    if (this._config.use_theme_background == true) {
        backgroundInherit = 'background: var(--ha-card-background,var(--card-background-color,#fff))!important; border: inherit !important; border-radius: inherit !important;';
    }
    if (this._config.useCustomSkin===true) {
        var skin = '#4682b4';
        if(this._config.skin) { skin = this._config.skin; }
        backgroundInherit = 'background: '+skin+' !important;';
    }
    const cssVars = html `<style>
                            :host {
                              --sz: ${scale};
                              --devicenamecolor: ${devicenamecolor};
                              --appButtonFilter: ${AppLaunchButtonFilterCssValue};
                            }
                            ${buttonHidingCss}
                            .AL1, .AL2 {
                              --sz: calc(${scale} * 2);
                              ${backgroundInherit}
                            }
                            .AL2 .appLauncherAppsContainer {
                              --sz: calc(${launcherscale} * 2);
                            }
                            .CC1, .CC2, .CC3 {
                              --sz: calc(${scale} * 1.2);
                            }
                            .ALControlsContainer{
                              --sz: calc(${scale} * 1.5);
                            }
                          </style>`;



    // Handle standard button highlight/lit states
    var powerStatusClass = ''
    var homeStatusClass = '';
    var playingStatusClass = '';
    var patchWallStatusClass = '';
    if ((this._config.hide_button_highlights != true)) {

        // Determine Power On/Off Status
        if(stateStr != 'off' && stateStr != 'unavailable') {
          powerStatusClass = ' litbutton';
        }
        if(stateStr == 'standby') {
          powerStatusClass = ' dimlitbutton';
        }

        // Determine Home Status
        if(['com.amazon.tv.launcher', 'com.google.android.tvlauncher', 'com.google.android.apps.tv.launcherx', 'Home'].includes(appId)) {
          homeStatusClass = ' litbutton';
        }

        // Determine Play/Pause
        var alwaysRegisterdAsPlaying = ['com.amazon.firebat', 'com.android.systemui', 'com.android.vending', 'com.android.tv.settings',
                                        'com.nvidia.shieldtech.accessoryui', 'com.esaba.downloader', 'com.amazon.venezia'];
        if(stateStr == 'playing' && !(alwaysRegisterdAsPlaying.includes(appId))) {
          playingStatusClass = ' litbutton';
        }

        // Determine Patchwall Status
        if(appId == 'com.mitv.tvhome.atv') {
          patchWallStatusClass = ' litbutton';
        }
    }

    // Get current device's Attributes AND use any applicable overrides from user conf
    var confRef = this._config;
    function getDeviceAttribute(deviceAttribute){
      return deviceAttributeQuery(deviceAttribute, confRef);
    }

    // Reuse the catalog for this configuration, including inputs and custom launchers
    let appmap;

    // get app button details from appmap json
    function getAppButtonData(config, key, attribute) {
      if (!key) return '';
      appmap ||= getAppMap(config);
      const app = appmap.get(key);
      if (!app) return ' ';
      const family = app[config.device_family];
      if (attribute !== 'active') return app[attribute] || family?.[attribute];
      if (['fire_tv_stick_4k_max_second_gen', 'fire_tv_stick_4k_second_gen'].includes(config.device_type)) {
        return 'appActiveUnknown';
      }
      if (typeof appId !== 'string') return '';
      const details = family && !app.androidName && !app.androidName2 && !app.appName ? family : app;
      return [details.androidName, details.androidName2, details.appName].includes(appId) ? 'appActive' : '';
    }

    const discoveredApps = savedDeviceApps(this.hass, this._config);

    function drawAppLaunchButtons(e, config, cols=3, max=6) {
        if (getDeviceAttribute('defaultRemoteStyle') === 'AL1' || getDeviceAttribute('defaultRemoteStyle') === 'AL2') {
          max = launcherSlotCount(config);
        }
        var spanclass = "three-col-span afappsgrid";
        if(cols == 2) {
          spanclass = "two-col-span nsappsgrid";
        }
        if(cols == 1) {
          spanclass = "appLauncherVerticalAppsContainer";
        }
        if(cols == 'fill') {
          spanclass = "appLauncherAppsContainer";
        }
        function showHide(buttonKey) {
          if (buttonKey === '') {
            return 'hidden';
          }
        }
        var buttonStyle = 'button';
        const appLaunchButtons = [];
        for(let i=1; i<=max; i++) {
          const appid = config["app_launch_" + i];
          appLaunchButtons.push(typeof appid === 'string' ? appid : '');
        }

        if (['apple-tv', 'chromecast'].includes(config.device_family)) buttonStyle = 'button-round';
        function sourceButton(val) {
          if (!val.startsWith('source:')) return;
          const source = decodeSource(val);
          const app = resolveDeviceApp(discoveredApps, source);
          const name = app?.name || source;
          const url = app?.icon && (e.hass.hassUrl ? e.hass.hassUrl(app.icon) : app.icon);
          const adaptive = url && iconSetting(config, app.id, 'adaptive_icon_backgrounds');
          return html`<button class="srcButton ${[appId, e.hass.states[config.entity]?.attributes.source].includes(source) ? 'appActive' : ''}"
            ?data-adaptive=${adaptive}
            ?data-contrast=${adaptive && iconSetting(config, app.id, 'adaptive_icon_contrast')}
            title=${name} aria-label=${name} @click=${() => {
              fireEvent(e, 'haptic', 'light');
              e.hass.callService('media_player', 'select_source', { entity_id: appCatalogState(e.hass, e._config)?.attributes.vibemote_entity || e._config.entity, source: app?.id || source });
            }}>${renderAppIcon(url, name, adaptive)}</button>`;
        }

        // Return button HTML
        if(['CC1', 'CC2', 'CC3', 'AR1', 'AR2', 'AR3'].includes(config.defaultRemoteStyle_override) || (['apple-tv', 'chromecast'].includes(config.device_family) && !(config.defaultRemoteStyle_override))) {
          return html `
            ${ appLaunchButtons.map(val => {
              if (val.startsWith('source:')) return sourceButton(val);
              if(val) {
                  return html `<button class="srcButton ${getAppButtonData(config, val, 'className')} ${getAppButtonData(config, val, 'active')} ${showHide(val)}" id="${val}-button" @click=${e.buttonDown}>
                                 ${renderLauncherFace(getAppButtonData(config, val, buttonStyle) || getAppButtonData(config, val, 'button'))}
                               </button>`;
              }
            })}
          `;
        }
        else {
          return html `
            <div class="${spanclass}">
            ${ appLaunchButtons.map(val => {
              if (val.startsWith('source:')) return sourceButton(val);
              return html `<button class="srcButton ${getAppButtonData(config, val, 'className')} ${getAppButtonData(config, val, 'active')} ${showHide(val)}" id="${val}-button" @click=${e.buttonDown}>
                             ${renderLauncherFace(getAppButtonData(config, val, 'button'))}
                           </button>`;

            })}
            </div>
          `;
        }
    }

    // Draw optional device name
    function drawDeviceName(e, config, section){
      if(!config.visible_name_text) { return };
      if(config.name_position=='bottom' && section=='bottom') {
        return html`<div class="deviceNameBottom">${config.visible_name_text}</div>`;
      }
      else if(config.name_position=='top' && section=='top') {
        return html`<div class="deviceNameTop">${config.visible_name_text}</div>`;
      }
      return;
    }

    // Draw optional Vibemote Version number
    function drawVibemoteVersionNumber(e, config){
      if(config.show_version_number === true) {
        return html ` <div class="vibemoteVersionNumber">${VibemoteFrontendVersion}</div>`;
      }
    }

    //Draw Optional MediaControl buttons on CC
    function drawMediaControlButtons(e, config) {
      if (config.show_media_controls==true) {
        return html`
          <button class="remote-button" id="rewind-button" @pointerdown=${e.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${e.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${e.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>
          `;
        }
        return;
    }

    // Reused SVG Logos
    function renderfiretvlogo() {
      return html`
          <!-- <div class="three-col-span">Remote name</div> -->
          <svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px"
          	 viewBox="0 0 1276 712" style="enable-background:new 0 0 1276 712;" xml:space="preserve" class="remote-logo">
            <style type="text/css">
            	.st0{fill:#0f0f0f;}
            </style>
           <g id="Layer_7">
          	<path class="st0" d="M168.6,30.3c0.3,0.6,0.8,0.5,1.3,0.5c10,0.7,19.9,2.4,29.6,5c1.2,0.3,2.3,0.7,3.4,1.2c3.5,1.5,5.8,4,6.2,7.9
          		c0.2,1.7,0.5,3.4,0.5,5.1c0.1,4.7,0.1,9.5,0,14.2c0,1.4-0.2,2.8-0.6,4.2c-0.5,2.9-3.1,5-6,4.9c-2,0.1-4,0-6-0.2
          		c-4-0.5-7.9-1.3-11.9-1.8c-7.1-1-14.2-1.2-21.3-0.6c-4.3,0.3-8.6,1-12.8,2.1c-2.4,0.7-4.8,1.6-7,2.7c-5.8,2.9-9.4,7.7-11.6,13.7
          		c-1.4,4-2.2,8.1-2.5,12.3c-0.4,4.8-0.3,9.6-0.3,14.5c0,11.3,0,22.5,0,33.8v3.2c0.7,0.2,1.4,0.3,2.1,0.3c4.1,0,8.2,0,12.4,0h51.3
          		c1.2,0,2.4,0,3.6,0.1c4.7,0.4,7.2,3.6,7.6,7.9c0,0.6,0,1.2,0,1.8c0,6.3,0,12.7,0,19c0.1,0.9,0,1.8-0.1,2.7c-1,4.9-3.6,6.5-7.8,7.2
          		c-1.1,0.1-2.2,0.2-3.3,0.1h-62.2h-3.3c-0.1,0.5-0.3,1.1-0.3,1.6c0,0.9,0,1.8,0,2.7c0,65.7,0,131.3,0,197c0,1.3,0,2.6-0.1,3.9
          		c-0.4,4.4-3.1,7.2-7.5,7.7c-0.6,0.1-1.2,0.1-1.8,0.1c-10.2,0-20.3,0-30.5,0c-1.3,0-2.6-0.2-3.8-0.6c-3.3-1.1-5-3.6-5.4-6.9
          		c-0.1-1.3-0.1-2.6-0.1-3.9c0-65.9,0-131.8,0-197.7v-3.8c-1-0.1-1.9-0.2-2.8-0.2c-11.2,0-22.3,0-33.5,0c-1.4,0-2.8-0.2-4.2-0.5
          		c-3.2-0.6-5.6-3.2-6-6.4c-0.1-0.3-0.1-0.6-0.2-0.9c0.1-0.4,0.1-0.8,0.2-1.2c0-4.1,0-8.2-0.1-12.3c0-1.2-0.1-2.4-0.1-3.6
          		c0.5-4.5,3.1-7,7.5-7.9c1.8-0.4,3.5-0.8,5.3-1c4-0.5,8-0.9,12-1.4c6.3-0.8,12.5-1.6,18.8-2.4c1-0.1,1.9-0.4,3.1-0.6v-3.1
          		c0-12.4,0-24.7,0-37.1c-0.1-8,0.5-16.1,1.9-24c1.2-7.6,3.5-15.1,6.7-22.1c3.9-8.5,9.7-16,17-21.8c9.6-7.6,20.7-11.7,32.7-13.7
          		c3.7-0.7,7.5-1.2,11.3-1.4c0.4-0.1,0.7-0.2,1-0.5H168.6z"/>
          	<path class="st0" d="M573.7,678c0-0.2,0-0.4-0.1-0.5c1.5,0,3-0.1,4.5-0.1h97.7c1.4,0,2.8,0.1,4.2,0.1c0,0.2-0.1,0.3-0.1,0.5
          		L573.7,678z"/>
          	<path class="st0" d="M32.7,167.3l0.9-0.1c0,1.2,0.1,2.4,0.1,3.6c0,4.1,0,8.2,0.1,12.3c0,0.4-0.1,0.8-0.2,1.2l-0.9-0.1V167.3z"/>
          	<path class="st0" d="M680,677.4c-1.4,0-2.8-0.1-4.2-0.1h-97.7c-1.5,0-3,0-4.5,0.1c-4.5-0.3-9-0.7-13.5-1.1
          		c-2.4-0.2-4.8-0.5-7.2-0.7c-8.1-0.8-16.2-1.9-24.2-3c-12.6-1.7-25.2-3.8-37.7-6.3c-9.3-1.8-18.7-3.9-27.9-6.1
          		c-17-4-33.8-8.7-50.4-14.1c-15.3-4.9-30.4-10.4-45.3-16.3c-14.9-6-29.6-12.4-44.1-19.5c-32.2-15.6-63.2-33.6-92.6-54
          		c-14-9.7-27.6-19.9-40.8-30.6c-9.3-7.5-18.4-15.3-27.3-23.3c-1.2-1.1-2.3-2.2-3.4-3.4c-1.4-1.7-2.2-3.9-2.2-6.1
          		c0-3.9,2.9-7.2,6.8-7.6c2.4-0.3,4.9,0.1,7,1.3c2.7,1.4,5.2,3,7.9,4.4c8.6,4.7,17.2,9.6,25.9,14.1s17.3,8.9,26.1,13.2
          		c14.4,7,28.9,13.5,43.7,19.7c15,6.3,30.2,12.2,45.5,17.7c17,6.1,34.2,11.7,51.5,16.8c16.8,5,33.8,9.5,50.9,13.5
          		c14.8,3.5,29.6,6.7,44.5,9.3c9.5,1.7,19,3.3,28.5,4.8c7.7,1.2,15.5,2.4,23.2,3.4c6,0.8,12,1.4,18,2c4.8,0.5,9.6,1.1,14.4,1.6
          		c2.8,0.3,5.6,0.5,8.4,0.7c4.3,0.4,8.6,0.8,12.9,1.1c4.6,0.3,9.2,0.6,13.8,0.8c6.6,0.4,13.2,0.7,19.9,1c3.1,0.1,6.2,0.1,9.3,0.2
          		c3.5,0,7,0.1,10.6,0.1c6,0.1,12.1,0.3,18.1,0.3c9.1-0.1,18.3-0.3,27.4-0.6c4.1-0.1,8.2-0.3,12.3-0.6c7.5-0.5,15-1,22.5-1.6
          		c3.6-0.3,7.2-0.5,10.8-0.8c5.1-0.5,10.2-1.1,15.3-1.6c2.2-0.2,4.4-0.4,6.6-0.7c4.6-0.5,9.2-1.1,13.7-1.7c3.8-0.5,7.6-0.9,11.4-1.4
          		c3.2-0.4,6.4-0.9,9.5-1.4c5.6-0.9,11.1-1.8,16.6-2.7c5.1-0.9,10.3-1.7,15.4-2.7c8.5-1.6,16.9-3.4,25.4-5.2
          		c7.2-1.5,14.3-3.2,21.4-4.8c16.6-3.9,33.1-8.4,49.4-13.3c28.7-8.5,56.9-18.5,84.6-29.8c3.3-1.4,6.7-2.8,10-4.2
          		c2.8-1.2,5.8-1.8,8.8-1.6c4.7,0.3,8.8,2.1,11.6,6.1c3.2,4.5,3,9.2,0.4,13.9c-1.5,2.4-3.4,4.5-5.8,6.1c-9.7,7.2-19.7,13.9-29.9,20.3
          		c-12.5,7.8-25.4,15.1-38.6,21.8c-18.5,9.5-37.5,18-56.8,25.6c-12.1,4.8-24.4,9.2-36.8,13.2c-16.4,5.3-33,10.1-49.7,14.3
          		c-11.3,2.8-22.6,5.4-34.1,7.7c-8.3,1.7-16.6,3-24.9,4.4c-5.9,1-11.9,2-17.8,2.8c-5.5,0.8-11,1.4-16.4,2c-4.6,0.6-9.2,1.1-13.8,1.6
          		C688.3,676.9,684.2,677.2,680,677.4z"/>
          	<path class="st0" d="M564.2,290c0.2,3.7,0.2,7.2,0.5,10.7c0.4,4.1,1,8.2,1.7,12.2c2,11.2,5.5,21.8,11.8,31.3
          		c6.1,9.2,14.7,16.5,24.8,20.9c6.8,3,14,5.1,21.3,6.3c9.2,1.5,18.6,2.1,27.9,1.8c4.7-0.1,9.4-0.3,14.1-0.8
          		c8.7-0.7,17.3-2.2,25.8-4.4c7.8-2.1,15.7-4.4,23.5-6.6c1.9-0.6,3.9-0.9,5.9-1c2.5,0,4.7,1.6,5.4,4c0.4,1,0.6,2.1,0.6,3.2
          		c0.1,6.2,0.1,12.5,0,18.7c0.1,3.9-2,7.6-5.5,9.4c-3.6,2-7.3,3.8-11.2,5.1c-9.6,3.4-19.5,6.1-29.6,8c-6.3,1.2-12.7,2.1-19,2.8
          		c-3.7,0.4-7.4,0.6-11.1,0.8c-3,0.2-6,0.4-9,0.4c-8.5,0-17.1-0.4-25.5-1.5c-10.6-1.2-21-3.7-31-7.3c-15.4-5.5-29.1-14.9-39.9-27.2
          		c-7.9-9.2-14.1-19.6-18.4-30.9c-3.7-9.5-6.4-19.5-8-29.6c-1.2-7.3-2-14.7-2.5-22.1c-0.5-8.8-0.6-17.7-0.2-26.5
          		c0.2-6.2,0.8-12.4,1.7-18.6c2.4-16.8,6.9-33,15.1-48c9.4-17.2,22.4-31,39.6-40.8c9.1-5.1,18.9-8.8,29.2-11.1
          		c7.2-1.6,14.6-2.6,22-3.1c6.1-0.4,12.2-0.5,18.4-0.2c8.9,0.3,17.8,1.7,26.4,4c13.3,3.6,25.2,9.7,35.4,19.1
          		c6.2,5.7,11.4,12.4,15.6,19.8c5.2,9.4,8.8,19.6,10.7,30.2c2.1,11.1,2.9,22.3,2.4,33.6c-0.2,4.7-0.3,9.4-0.7,14.1
          		c-0.3,5.4-1.1,10.8-2.2,16.1c-1.3,5.3-3.4,6.9-8.9,7.2c-1.1,0-2.2,0-3.3,0H567.6C566.5,289.9,565.4,290,564.2,290z M687.7,256.8
          		c0.2-2.4,0.5-4.5,0.5-6.6c0.3-7.1-0.1-14.3-1-21.3c-0.9-6.5-2.7-12.8-5.4-18.7c-5.2-11.4-15-20.1-26.9-23.8
          		c-6.5-2-13.3-3.1-20.1-3.3c-3.4-0.1-6.8,0-10.2,0.4c-5,0.4-9.9,1.3-14.8,2.6c-13.1,3.6-24.5,12-31.9,23.4c-4.4,7-7.7,14.6-9.8,22.5
          		c-1.5,6-2.7,12.1-3.4,18.3c-0.1,1-0.2,2-0.2,3c0,1.1-0.4,2.2,0.1,3.2c0.3,0.1,0.6,0.2,0.9,0.2L687.7,256.8z"/>
          	<path class="st0" d="M847.4,192.2c-1.3,0-2.3-0.1-3.3-0.1c-10.6,0-21.1,0-31.7,0c-1.5,0-3-0.2-4.5-0.5c-3.5-0.8-5.4-3.3-6-6.8
          		c-0.1-0.9-0.2-1.8-0.2-2.7c0-4.2,0-8.4,0-12.7c0-0.7,0-1.4,0.1-2.1c0.4-3.6,2.1-6.3,5.7-7.3c2-0.6,4.1-1.1,6.1-1.5
          		c4-0.6,8-0.9,12-1.4c4.2-0.5,8.4-1.1,12.5-1.6c2.2-0.3,4.4-0.5,6.6-0.8c1.3-0.2,2.6-0.4,4-0.6c0.2-1.5,0.5-2.8,0.7-4.2
          		c0.5-4.8,0.9-9.6,1.4-14.4s1.1-9.4,1.6-14.1c0.3-2.7,0.5-5.4,0.8-8.1c0.5-4.9,1.1-9.8,1.6-14.7c0.3-2.4,0.5-4.8,0.7-7.2
          		c0.2-1.5,0.6-3,1.4-4.3c1.2-2.4,3.5-4,6.2-4.3c1.8-0.3,3.6-0.4,5.4-0.4c4.6-0.1,9.3-0.1,13.9,0c2.2,0,4.4,0.1,6.6,0.3
          		c4.5,0.4,7.3,3.3,7.7,7.8c0.1,1,0.1,2,0.1,3v55.8c0,1.1,0.1,2.2,0.1,3.3c1.1,0.3,2.2,0.4,3.4,0.3c19.7,0,39.4,0,59.2,0
          		c1.6,0,3.2,0.1,4.8,0.3c3.5,0.4,6.3,3.1,6.8,6.6c0.2,1.1,0.3,2.2,0.4,3.3c0,6.2,0,12.5,0,18.7c0,1.4-0.2,2.8-0.6,4.2
          		c-0.6,2.8-2.9,5-5.8,5.5c-1.6,0.3-3.2,0.4-4.8,0.5c-19.9,0-39.9,0-59.8,0H897c-0.1,0.7-0.2,1.2-0.3,1.8s0,1.2,0,1.8
          		c0,46.6,0,93.2,0,139.7c-0.1,4.9,0.5,9.8,1.8,14.6c1.3,4.5,3.3,8.6,7,11.8c3,2.5,6.6,4.3,10.4,5.2c6.7,1.7,13.7,2.3,20.6,1.9
          		c7.8-0.5,15.6-1.5,23.3-3.1c1.7-0.3,3.4-0.6,5.1-0.8c1.4-0.2,2.8-0.1,4.2,0.3c1.7,0.4,3.1,1.7,3.5,3.4c0.4,1.3,0.7,2.7,0.7,4.1
          		c0.1,5.7,0.1,11.5,0,17.2c-0.1,1.7-0.3,3.4-0.8,5c-0.5,2.2-1.9,4.1-3.8,5.2c-1.6,1-3.4,1.8-5.2,2.4c-4.9,1.6-9.8,2.8-14.9,3.6
          		c-5.7,1-11.5,1.6-17.3,2c-6.2,0.5-12.5,0.6-18.7,0.3c-11-0.5-21.8-2.2-31.9-6.8c-12.1-5.3-21.7-15.1-26.8-27.3
          		c-3-7-4.9-14.5-5.7-22.1c-0.7-6.2-1-12.4-0.9-18.6c0-45.9,0-91.7,0-137.6L847.4,192.2z"/>
          	<path class="st0" d="M1120.6,359.9c1.1-3.1,2-5.5,2.9-7.9c6.3-18,12.6-36,18.9-54c7.9-22.4,15.7-44.9,23.6-67.3
          		c5.2-14.7,10.3-29.3,15.5-44c2.4-6.8,4.8-13.6,7.2-20.4c1-2.6,2.1-5.2,3.4-7.7c1.5-2.9,4.4-4.8,7.7-5c2.3-0.2,4.6-0.4,6.9-0.4
          		c8.2-0.1,16.3-0.1,24.4,0c1.5,0,3,0.1,4.5,0.4c2.8,0.5,4.3,2.3,4.4,5.2c0.1,2.4-0.3,4.8-1.2,7c-9.1,22.8-18.1,45.5-27,68.3
          		c-9.2,23.3-18.4,46.7-27.7,70c-6.4,16.1-12.7,32.1-19.1,48.1c-5.6,14.1-11.2,28.2-16.8,42.3c-0.5,1.3-1.2,2.5-1.8,3.8
          		c-1.9,4.4-5.5,6.5-10.2,6.8c-0.8,0.1-1.6,0.1-2.4,0.1c-9.9,0-19.7,0-29.6-0.1c-1.4-0.1-2.8-0.3-4.2-0.6c-2.8-0.4-5.3-2.2-6.6-4.8
          		c-1-1.9-2-3.7-2.8-5.7c-14.7-36.6-29.3-73.3-43.8-109.9c-8.6-21.6-17.2-43.3-25.8-64.9c-6.2-15.7-12.5-31.3-18.7-47
          		c-1-2.6-2-5.2-3-7.9c-0.7-1.7-1-3.5-0.9-5.3c0.2-3.2,1.7-5.1,4.8-5.7c1.2-0.2,2.4-0.4,3.6-0.4c9.5,0,18.9,0,28.4,0c2,0,4,0.2,6,0.5
          		c3.1,0.2,5.8,2,7.3,4.7c1.1,2,2.1,4.1,3,6.2c2.5,6.9,4.9,13.8,7.4,20.7l19.9,56.9l23.6,67l17.1,48.5
          		C1119.9,358.1,1120.1,358.6,1120.6,359.9z"/>
          	<path class="st0" d="M412.5,219.5v3.8c0,56.7,0,113.4,0,170.2c0.1,1.9-0.1,3.8-0.5,5.7c-1,3.5-3.4,5.3-6.8,6c-1,0.2-2,0.2-3,0.2
          		h-29c-1.6,0-3.2-0.2-4.7-0.7c-2.3-0.8-4.1-2.6-4.8-5c-0.4-1.4-0.6-2.7-0.6-4.2c-0.1-2.1,0-4.2,0-6.3c0-74.9,0-149.9,0-224.8
          		c-0.1-1.7,0.1-3.4,0.5-5.1c0.5-2.5,2.4-4.5,4.9-5.2c1.6-0.5,3.3-0.8,5-0.8c7-0.1,14.1-0.1,21.1,0c1.5,0,3,0.2,4.5,0.5
          		c3.3,0.6,5.9,3.1,6.6,6.3c0.5,2.1,0.9,4.3,1.2,6.5c0.6,4.4,1.1,8.8,1.7,13.1c0.3,2.4,0.5,4.8,0.8,7.2c0.1,1,0.3,1.9,0.5,3.2
          		c1.4-1.1,2.7-2.4,3.9-3.7c8.8-8.9,18-17.2,28.9-23.5c8.3-4.8,17.3-8.2,26.7-9.9c8-1.4,16.2-1.9,24.3-1.5c1.7,0.1,3.4,0.2,5.1,0.4
          		c1.2,0.2,2.4,0.4,3.5,0.9c2.8,1,4.8,3.6,4.9,6.7c0.1,0.8,0.1,1.6,0.1,2.4c0,8.3,0,16.7,0,25c0.1,1.7-0.1,3.4-0.6,5.1
          		c-0.7,2.2-2.4,3.8-4.6,4.3c-1.6,0.4-3.3,0.6-5,0.5c-7.3-0.3-14.6-1.2-22-0.9c-12.9,0.5-25.5,3.2-37.4,8.2
          		c-8.5,3.6-16.5,8.4-23.6,14.2C413.5,218.5,413.1,218.9,412.5,219.5z"/>
          	<path class="st0" d="M298.4,279.2c0,38.4,0,76.8,0,115.2c0,1.5-0.1,3-0.4,4.5c-0.9,4-3.8,5.7-7.2,6.2c-0.8,0.1-1.6,0.1-2.4,0.1
          		c-9.7,0-19.3,0-29,0c-1.5,0-3-0.2-4.5-0.6c-2.7-0.6-4.8-2.8-5.3-5.6c-0.3-1.5-0.5-3-0.6-4.5c0-0.5,0-1,0-1.5
          		c0-75.9,0-151.9,0-227.8c-0.1-1.9,0.1-3.8,0.5-5.7c0.6-3.2,3.2-5.6,6.3-6.1c1.5-0.3,3-0.4,4.5-0.4c9.1,0,18.1,0,27.2,0
          		c1.3,0,2.6,0.1,3.9,0.4c4.9,0.9,6.5,3.9,7,7.5c0.1,1.1,0.1,2.2,0.1,3.3L298.4,279.2z"/>
          	<path class="st0" d="M1036.1,466.5c6.1,0.3,12.3,0.4,18.4,0.9c10.4,0.8,20.8,2.3,30.8,5.4c2.8,0.9,5.4,2.1,8.1,3.2
          		c4.8,2,7.1,5.9,7.9,10.9c0.9,5.3,0.8,10.6,0.7,15.9c-0.3,6.9-1,13.8-2.3,20.6c-2,11.5-4.9,22.8-8.6,33.8
          		c-5.3,15.9-12.4,31.2-21.2,45.5c-5.2,8.4-11.1,16.3-17.8,23.5c-3.7,4.1-7.7,7.9-12,11.4c-1.4,1.3-3.1,2.3-4.9,2.9
          		c-1.1,0.4-2.3,0.6-3.5,0.6c-3.7,0.1-6-2.6-5.5-6.2c0.3-1.6,0.7-3.1,1.4-4.6c1.9-5.1,4-10.1,6-15.1c5.4-13.8,10.5-27.8,15-41.9
          		c3.1-9.6,5.6-19.3,7.6-29.1c0.8-3.9,1.2-7.9,1.6-11.9c0.3-3.4,0.2-6.8-0.2-10.2c-0.1-0.6-0.1-1.2-0.2-1.8c-0.8-5-4.1-9.2-8.7-11.2
          		c-4.1-1.8-8.5-3.1-13-3.8c-4.7-0.8-9.4-1.1-14.1-1.4c-6.6-0.4-13.3-0.4-19.9-0.3c-5.3,0.1-10.6,0.5-15.9,0.9
          		c-3.6,0.2-7.2,0.4-10.8,0.8c-6,0.5-12,1.1-18,1.7c-4.5,0.4-9,0.9-13.5,1.4c-2.4,0.3-4.8,0.7-7.2,0.9c-1.6,0.2-3.2,0.2-4.8,0.3
          		c-0.4,0-0.8,0-1.2-0.1c-4.3-0.7-6.2-3.5-4.6-7.8c0.5-1.2,1.2-2.3,2.1-3.3c1.2-1.3,2.6-2.5,4.1-3.5c11.2-7.7,23.5-13.7,36.4-17.8
          		c10.1-3.3,20.5-5.8,31-7.4c7.4-1.2,14.9-2,22.4-2.4C1026.3,467,1031.2,466.8,1036.1,466.5z"/>
          	<path class="st0" d="M274.1,49c4.6-0.3,9.3,0.5,13.6,2.2c7.4,2.9,13.2,9,15.5,16.6c2.3,7,2.3,14.6,0,21.6c-2.9,9.1-9,15-18.2,17.7
          		c-7.5,2.3-15.4,2.2-22.8-0.2c-9.2-2.9-15.2-9.1-17.9-18.4c-2-6.6-1.9-13.6,0.2-20.2c3.2-10.2,10.3-16.2,20.6-18.7
          		C268.1,49.1,271.1,48.8,274.1,49z"/>
              </g>
         </svg>
      `;
    }

    function renderAmazonArrowlogo() {
      return html`<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" x="0px" y="0px" viewBox="0 0 733 200" style="enable-background:new 0 0 1276 712;" xml:space="preserve" class="remote-logo"><g><path style="stroke:none;stroke-width:1;stroke-dasharray:none;stroke-linecap:butt;stroke-dashoffset:0;stroke-linejoin:miter;stroke-miterlimit:4;fill:#0f0f0f;fill-rule:nonzero;opacity:1" transform="matrix(.75 0 0 .75 -112.16 -331.09)" d="M680 677.4c-1.4 0-2.8-.1-4.2-.1h-97.7c-1.5 0-3 0-4.5.1-4.5-.3-9-.7-13.5-1.1-2.4-.2-4.8-.5-7.2-.7-8.1-.8-16.2-1.9-24.2-3-12.6-1.7-25.2-3.8-37.7-6.3-9.3-1.8-18.7-3.9-27.9-6.1-17-4-33.8-8.7-50.4-14.1-15.3-4.9-30.4-10.4-45.3-16.3-14.9-6-29.6-12.4-44.1-19.5-32.2-15.6-63.2-33.6-92.6-54-14-9.7-27.6-19.9-40.8-30.6-9.3-7.5-18.4-15.3-27.3-23.3-1.2-1.1-2.3-2.2-3.4-3.4-1.4-1.7-2.2-3.9-2.2-6.1 0-3.9 2.9-7.2 6.8-7.6 2.4-.3 4.9.1 7 1.3 2.7 1.4 5.2 3 7.9 4.4 8.6 4.7 17.2 9.6 25.9 14.1s17.3 8.9 26.1 13.2c14.4 7 28.9 13.5 43.7 19.7 15 6.3 30.2 12.2 45.5 17.7 17 6.1 34.2 11.7 51.5 16.8 16.8 5 33.8 9.5 50.9 13.5 14.8 3.5 29.6 6.7 44.5 9.3 9.5 1.7 19 3.3 28.5 4.8 7.7 1.2 15.5 2.4 23.2 3.4 6 .8 12 1.4 18 2 4.8.5 9.6 1.1 14.4 1.6 2.8.3 5.6.5 8.4.7 4.3.4 8.6.8 12.9 1.1 4.6.3 9.2.6 13.8.8 6.6.4 13.2.7 19.9 1 3.1.1 6.2.1 9.3.2 3.5 0 7 .1 10.6.1 6 .1 12.1.3 18.1.3 9.1-.1 18.3-.3 27.4-.6 4.1-.1 8.2-.3 12.3-.6 7.5-.5 15-1 22.5-1.6 3.6-.3 7.2-.5 10.8-.8 5.1-.5 10.2-1.1 15.3-1.6 2.2-.2 4.4-.4 6.6-.7 4.6-.5 9.2-1.1 13.7-1.7 3.8-.5 7.6-.9 11.4-1.4 3.2-.4 6.4-.9 9.5-1.4 5.6-.9 11.1-1.8 16.6-2.7 5.1-.9 10.3-1.7 15.4-2.7 8.5-1.6 16.9-3.4 25.4-5.2 7.2-1.5 14.3-3.2 21.4-4.8 16.6-3.9 33.1-8.4 49.4-13.3 28.7-8.5 56.9-18.5 84.6-29.8 3.3-1.4 6.7-2.8 10-4.2 2.8-1.2 5.8-1.8 8.8-1.6 4.7.3 8.8 2.1 11.6 6.1 3.2 4.5 3 9.2.4 13.9-1.5 2.4-3.4 4.5-5.8 6.1-9.7 7.2-19.7 13.9-29.9 20.3-12.5 7.8-25.4 15.1-38.6 21.8-18.5 9.5-37.5 18-56.8 25.6-12.1 4.8-24.4 9.2-36.8 13.2-16.4 5.3-33 10.1-49.7 14.3-11.3 2.8-22.6 5.4-34.1 7.7-8.3 1.7-16.6 3-24.9 4.4-5.9 1-11.9 2-17.8 2.8-5.5.8-11 1.4-16.4 2-4.6.6-9.2 1.1-13.8 1.6-4.1.5-8.2.8-12.4 1z"/><path style="stroke:none;stroke-width:1;stroke-dasharray:none;stroke-linecap:butt;stroke-dashoffset:0;stroke-linejoin:miter;stroke-miterlimit:4;fill:#0f0f0f;fill-rule:nonzero;opacity:1" transform="matrix(.75 0 0 .75 -112.16 -331.09)" d="M1036.1 466.5c6.1.3 12.3.4 18.4.9 10.4.8 20.8 2.3 30.8 5.4 2.8.9 5.4 2.1 8.1 3.2 4.8 2 7.1 5.9 7.9 10.9.9 5.3.8 10.6.7 15.9-.3 6.9-1 13.8-2.3 20.6-2 11.5-4.9 22.8-8.6 33.8-5.3 15.9-12.4 31.2-21.2 45.5-5.2 8.4-11.1 16.3-17.8 23.5-3.7 4.1-7.7 7.9-12 11.4-1.4 1.3-3.1 2.3-4.9 2.9-1.1.4-2.3.6-3.5.6-3.7.1-6-2.6-5.5-6.2.3-1.6.7-3.1 1.4-4.6 1.9-5.1 4-10.1 6-15.1 5.4-13.8 10.5-27.8 15-41.9 3.1-9.6 5.6-19.3 7.6-29.1.8-3.9 1.2-7.9 1.6-11.9.3-3.4.2-6.8-.2-10.2-.1-.6-.1-1.2-.2-1.8-.8-5-4.1-9.2-8.7-11.2-4.1-1.8-8.5-3.1-13-3.8-4.7-.8-9.4-1.1-14.1-1.4-6.6-.4-13.3-.4-19.9-.3-5.3.1-10.6.5-15.9.9-3.6.2-7.2.4-10.8.8-6 .5-12 1.1-18 1.7-4.5.4-9 .9-13.5 1.4-2.4.3-4.8.7-7.2.9-1.6.2-3.2.2-4.8.3-.4 0-.8 0-1.2-.1-4.3-.7-6.2-3.5-4.6-7.8.5-1.2 1.2-2.3 2.1-3.3 1.2-1.3 2.6-2.5 4.1-3.5 11.2-7.7 23.5-13.7 36.4-17.8 10.1-3.3 20.5-5.8 31-7.4 7.4-1.2 14.9-2 22.4-2.4 4.6-.3 9.5-.5 14.4-.8z"/></g></svg>
      `;
    }

    function renderAmazonNameWithArrowLogo() {
      return html`<svg id="svg" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0, 0, 400,140.46511627906978" xml:space="preserve" x="0px" y="0px" class="remote-logo" style="margin-top: 90px;"><g id="svgg"><path id="path0" d="M36.047 13.922 C 25.440 15.663,18.409 21.339,16.256 29.898 C 15.386 33.355,15.944 33.716,23.234 34.417 C 30.107 35.077,29.928 35.133,31.381 31.849 C 35.652 22.191,47.907 24.668,47.907 35.188 L 47.907 38.454 43.140 39.025 C 24.310 41.281,17.443 45.404,14.649 56.130 C 9.599 75.517,31.970 87.543,47.354 73.711 C 50.201 71.152,50.324 71.150,52.031 73.631 C 56.460 80.068,57.623 80.160,64.096 74.585 C 70.037 69.467,69.989 69.602,67.234 65.658 C 64.385 61.578,64.186 60.199,64.186 44.481 C 64.186 26.725,63.554 23.541,59.226 19.494 C 54.323 14.909,44.469 12.540,36.047 13.922 M186.744 13.922 C 176.330 15.631,169.990 20.534,167.390 28.888 C 165.975 33.434,166.192 33.603,174.534 34.465 C 180.636 35.095,181.475 34.834,182.015 32.134 C 182.650 28.960,186.790 26.067,190.698 26.067 C 195.996 26.067,198.575 29.032,198.594 35.144 L 198.605 38.427 190.985 39.444 C 173.765 41.743,166.724 46.806,165.131 58.037 C 162.420 77.148,182.807 86.721,198.346 73.634 L 201.111 71.305 203.071 73.969 C 207.640 80.175,208.370 80.214,214.845 74.602 C 220.532 69.673,220.651 69.411,218.542 66.499 C 215.103 61.751,215.144 62.006,214.858 43.721 C 214.565 24.975,214.487 24.520,210.880 20.508 C 206.094 15.184,195.940 12.413,186.744 13.922 M103.899 14.583 C 99.212 15.774,95.610 18.697,93.516 23.008 L 92.605 24.884 92.581 20.847 C 92.549 15.291,92.629 15.349,84.923 15.349 C 76.242 15.349,77.209 11.371,77.209 47.058 C 77.209 82.676,76.169 78.605,85.269 78.605 C 94.395 78.605,93.488 80.962,93.488 57.232 C 93.488 45.213,93.678 36.835,93.983 35.415 C 95.655 27.619,105.435 26.650,107.490 34.077 C 107.875 35.469,108.008 42.004,107.942 56.367 C 107.830 81.094,106.905 78.605,116.207 78.605 C 125.083 78.605,124.186 80.942,124.186 57.818 C 124.186 38.303,124.445 34.648,125.977 32.558 C 129.093 28.308,135.775 28.118,138.015 32.217 C 138.762 33.584,138.849 35.710,138.967 55.581 C 139.121 81.421,138.135 78.605,147.032 78.605 C 155.910 78.605,154.946 81.978,154.786 51.460 L 154.651 25.814 153.433 23.216 C 147.911 11.442,127.228 11.472,123.487 23.259 C 123.044 24.655,122.683 24.419,121.030 21.656 C 117.442 15.657,110.671 12.862,103.899 14.583 M298.774 14.615 C 285.440 17.133,277.963 28.760,277.963 46.977 C 277.963 67.645,287.466 79.560,303.922 79.525 C 321.679 79.488,332.781 61.905,329.312 39.314 C 326.649 21.981,313.990 11.742,298.774 14.615 M365.706 14.444 C 361.132 15.347,357.594 18.136,355.118 22.791 L 353.510 25.814 353.499 21.063 C 353.490 16.848,353.387 16.257,352.589 15.830 C 351.292 15.136,339.868 15.202,339.163 15.907 C 338.059 17.010,338.392 77.528,339.504 78.123 C 341.175 79.017,352.760 78.736,353.625 77.780 C 354.279 77.057,354.391 74.526,354.535 57.199 C 354.706 36.517,354.794 35.590,356.865 32.546 C 360.199 27.648,366.045 27.784,368.605 32.821 C 369.488 34.558,369.542 35.722,369.674 55.802 C 369.840 81.258,368.901 78.605,377.747 78.605 C 387.145 78.605,386.185 81.574,385.918 53.326 C 385.653 25.244,385.460 23.888,381.050 19.006 C 377.570 15.154,371.401 13.320,365.706 14.444 M229.395 15.907 C 228.463 16.840,228.641 26.700,229.605 27.501 C 230.182 27.981,232.851 28.197,240.345 28.372 L 250.317 28.605 246.877 33.488 C 225.578 63.731,226.518 62.053,226.514 69.846 C 226.510 77.165,227.179 78.065,231.128 76.064 C 240.755 71.186,254.759 70.813,265.639 75.147 C 270.087 76.918,271.392 77.100,271.811 76.008 C 272.287 74.767,272.123 64.647,271.611 63.690 C 270.386 61.400,262.537 58.786,254.613 58.027 L 248.986 57.488 255.726 47.930 C 259.433 42.673,264.371 35.651,266.698 32.326 L 270.930 26.279 271.089 21.495 C 271.198 18.214,271.071 16.496,270.684 16.029 C 269.925 15.115,230.304 14.998,229.395 15.907 M307.428 27.202 C 313.604 30.396,314.956 57.591,309.296 64.786 C 306.278 68.623,300.348 68.160,297.847 63.893 C 293.908 57.172,293.838 34.517,297.741 29.556 C 300.024 26.654,304.340 25.605,307.428 27.202 M47.816 53.140 C 47.451 62.310,43.833 67.442,37.733 67.442 C 29.210 67.442,28.768 53.144,37.183 49.647 C 38.778 48.984,43.987 48.007,46.221 47.952 L 48.024 47.907 47.816 53.140 M198.505 53.140 C 198.109 62.691,194.321 67.858,188.093 67.341 C 183.971 66.999,181.860 64.277,181.860 59.302 C 181.860 52.235,187.225 48.191,196.919 47.952 L 198.722 47.907 198.505 53.140 M243.256 81.389 C 228.857 83.572,219.241 91.284,232.867 89.721 C 239.505 88.959,250.067 88.951,250.823 89.707 C 251.112 89.996,251.700 90.233,252.129 90.233 C 255.453 90.233,254.387 98.588,249.481 110.993 C 246.496 118.538,247.584 119.927,252.619 115.000 C 259.876 107.900,266.457 88.534,263.140 84.042 C 261.471 81.783,250.399 80.306,243.256 81.389 M66.777 85.382 C 65.908 86.252,65.914 86.189,66.554 87.536 C 66.995 88.465,68.278 89.636,73.844 94.186 C 74.469 94.698,75.378 95.483,75.863 95.930 C 76.348 96.378,76.871 96.744,77.026 96.744 C 77.182 96.744,78.314 97.529,79.543 98.488 C 80.771 99.448,83.151 101.070,84.832 102.093 C 86.512 103.116,87.891 104.227,87.897 104.562 C 87.902 104.897,88.107 105.048,88.351 104.897 C 88.595 104.746,90.741 105.739,93.119 107.103 C 95.496 108.468,98.119 109.859,98.948 110.195 C 99.776 110.531,100.319 111.023,100.155 111.289 C 99.985 111.563,100.081 111.633,100.377 111.450 C 100.664 111.273,101.690 111.529,102.658 112.020 C 105.733 113.580,113.579 116.674,118.146 118.128 C 120.573 118.901,122.977 119.723,123.488 119.956 C 124.000 120.188,126.721 120.842,129.535 121.409 C 132.349 121.976,134.965 122.547,135.349 122.680 C 136.342 123.022,136.653 123.073,144.651 124.221 C 158.125 126.156,179.965 125.596,191.395 123.024 C 192.930 122.678,195.442 122.251,196.977 122.074 C 198.512 121.897,199.872 121.608,200.000 121.432 C 200.260 121.075,204.016 120.062,206.512 119.676 C 207.407 119.538,208.380 119.232,208.673 118.997 C 208.967 118.762,209.681 118.478,210.259 118.367 C 214.875 117.478,232.958 109.228,238.456 105.503 C 239.525 104.779,240.624 104.186,240.898 104.186 C 241.171 104.186,241.395 103.991,241.395 103.752 C 241.395 103.514,241.784 103.195,242.258 103.045 C 243.660 102.600,246.512 99.463,246.512 98.367 C 246.512 96.103,242.980 94.880,240.285 96.210 C 238.420 97.131,232.318 99.484,229.767 100.266 C 228.360 100.697,225.463 101.652,223.328 102.388 C 221.193 103.124,217.635 104.150,215.421 104.668 C 213.207 105.187,210.663 105.808,209.767 106.048 C 207.561 106.641,199.114 108.222,195.116 108.790 C 193.326 109.045,190.500 109.469,188.836 109.733 C 184.407 110.436,166.615 111.237,161.689 110.955 C 159.353 110.821,155.244 110.594,152.558 110.450 C 147.383 110.173,144.247 109.792,134.884 108.299 C 128.517 107.284,125.738 106.752,123.256 106.072 C 122.360 105.827,120.058 105.276,118.140 104.847 C 111.693 103.407,99.606 99.408,92.326 96.306 C 91.814 96.088,90.244 95.449,88.837 94.886 C 86.674 94.020,74.114 87.849,69.535 85.402 C 67.808 84.480,67.681 84.479,66.777 85.382 " stroke="none" fill="#0f0f0f" fill-rule="evenodd"></path></g></svg>`;
    }

    function renderMiLogo() {
      return html`<svg xmlns="http://www.w3.org/2000/svg" width="55" height="50" xml:space="preserve" viewBox="0 70 300 55" class="remote-logo miLogo"><path style="stroke:none;stroke-width:1;stroke-dasharray:none;stroke-linecap:butt;stroke-dashoffset:0;stroke-linejoin:miter;stroke-miterlimit:4;fill:#000;fill-rule:nonzero;opacity:1" transform="translate(99.01 41.62)" d="M204.546-41.122c1.759 0 3.223 1.417 3.223 3.161v189.386c0 1.715-1.464 3.139-3.223 3.139H163.05c-1.781 0-3.228-1.424-3.228-3.139V-37.961c0-1.743 1.446-3.161 3.228-3.161h41.496zm-180.078 0c31.303 0 64.033 1.435 80.176 17.589 15.871 15.897 17.59 47.549 17.656 78.286v96.671c0 1.715-1.446 3.139-3.219 3.139h-41.49c-1.777 0-3.229-1.424-3.229-3.139V53.09c-.044-17.167-1.031-34.81-9.884-43.692C56.858 1.757 42.639.007 27.853-.356h-75.21c-1.764 0-3.208 1.419-3.208 3.136v148.645c0 1.715-1.462 3.139-3.237 3.139h-41.516c-1.774 0-3.201-1.424-3.201-3.139V-37.961c0-1.743 1.426-3.161 3.201-3.161H24.468zm9.287 75.427c1.766 0 3.201 1.413 3.201 3.143v113.977c0 1.715-1.436 3.139-3.201 3.139H-9.829c-1.792 0-3.228-1.424-3.228-3.139V37.448c0-1.73 1.436-3.143 3.228-3.143h43.584z"></path></svg>`;
    }

    function renderXiaomiLogo() {
      return html`<svg xmlns="http://www.w3.org/2000/svg" viewbox="0 0 281 46" width="281" height="46" xml:space="preserve" class="remote-logo xiaomiLogo"><path style="stroke:none;stroke-width:1;stroke-dasharray:none;stroke-linecap:butt;stroke-dashoffset:0;stroke-linejoin:miter;stroke-miterlimit:4;fill:#000;fill-rule:nonzero;opacity:1" transform="translate(.5 .5)" d="M158.12.7c-6.42 0-12.86.81-16.92 4.81s-5.64 10-5.64 17.38S137 36.16 141 40.16s10.66 5 17.08 5 12.86-.86 16.92-4.86 5.67-10 5.67-17.41-1.43-13.24-5.49-17.23S164.55.7 158.12.7zm9.75 32.82c-2.27 2.58-6.37 3-9.75 3s-7.47-.45-9.74-3S146 27.38 146 22.9s.15-7.95 2.41-10.54 5.9-3 9.74-3 7.48.45 9.74 3 2.41 6.05 2.41 10.54-.17 8.03-2.43 10.62zM69.1 1.49H60a.69.69 0 0 0-.7.69v41.49a.69.69 0 0 0 .7.69h9.1a.7.7 0 0 0 .7-.69V2.18a.7.7 0 0 0-.7-.69zM30.87 22.57 47 2.57a.66.66 0 0 0-.52-1.08H34.87a.9.9 0 0 0-.71.35L23.48 16 13.07 1.85a.9.9 0 0 0-.71-.36H.68a.66.66 0 0 0-.52 1.08l16.35 20.37L.14 43.29a.66.66 0 0 0 .52 1.07h11.68a.9.9 0 0 0 .72-.37L24 29.89 34.29 44a.91.91 0 0 0 .72.36h11.53a.66.66 0 0 0 .52-1.07zM252.33 4.64c-3.7-3.44-9.65-3.86-14.46-3.86-6.22 0-10.18 1.32-12.58 2.56h-1.67c-2.35-1.3-6.49-2.56-13-2.56-4.82 0-10.72.35-14.36 3.41-3 2.52-3.71 5.89-3.71 12.79v26.67a.7.7 0 0 0 .71.69h9.09a.7.7 0 0 0 .71-.69V21.7c0-4-.15-8.08.7-9.62.67-1.2 1.71-2.53 6.65-2.53 5.89 0 7.28.41 8.21 3a9.37 9.37 0 0 1 .38 2.56v28.54a.69.69 0 0 0 .7.69h9.09a.7.7 0 0 0 .71-.69V15.13a9.37 9.37 0 0 1 .38-2.56c.93-2.61 2.31-3 8.2-3 4.94 0 6 1.33 6.65 2.53.86 1.54.7 5.66.7 9.62v22a.7.7 0 0 0 .71.69h9.09a.7.7 0 0 0 .7-.69v-25c0-7.28-.23-10.95-3.6-14.08zM121.82 7.18C117.62 1.39 110-.36 102.14.06a56 56 0 0 0-15 2.66c-.88.33-.77 1.09-.78 1.55 0 1.53-.15 5.49-.14 7.1 0 .71.87 1 1.6.78a56.6 56.6 0 0 1 12.62-3c4.67-.38 11 0 12.76 2.65.83 1.26.87 3.19 1 5.16a78.77 78.77 0 0 0-11.51-.4c-3.35.15-9.69.44-13.5 2.44-3.06 1.63-4.86 3.11-5.82 5.87a17 17 0 0 0-.73 7.06c.56 5 2.28 7.43 4.61 9.15 3.67 2.72 8.31 4.15 17.89 3.94 12.75-.28 16.1-4.4 17.79-7.33 2.88-5 2.38-12.85 2.29-17.68-.03-2.01-.33-8.59-3.4-12.83zm-8.31 26.17c-1.2 2.53-5.49 2.92-8 3-4.7.21-8.16 0-10.4-1.08A5.12 5.12 0 0 1 92.4 31c-.08-1.63-.05-2.46.68-3.43 1.66-2.15 6-2.61 10.41-2.78a78.94 78.94 0 0 1 10.94.63c-.03 3.24-.24 6.5-.92 7.93zM280.17 1.49h-9.09a.7.7 0 0 0-.71.69v41.49a.7.7 0 0 0 .71.69h9.09a.7.7 0 0 0 .71-.69V2.18a.7.7 0 0 0-.71-.69z"/></svg>`;
    }

    // Render Amazon Fire Remote Style AF1
    // TODO: AF1 does not seem to scale properly
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF1' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body">

          <div> </div>
          <div class="notch notchtall"> </div>
          <div style="display: inherit;"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderAmazonNameWithArrowLogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Amazon Fire Remote Style AF2
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF2' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body">

          <div> </div>
          <div class="notch notchtall"> </div>
          <div style="display: inherit;"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <div> </div>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>
          <div> </div>

          <div class="eightygap"> </div>
          <div> </div>
          <div> </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderAmazonArrowlogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Amazon Fire Remote Style AF3
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF3' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body">

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="notch"> </div>
          <div style="display: inherit;"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <div> </div>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>
          <div> </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderAmazonArrowlogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Amazon Fire Remote Style AF4
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF4' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body">

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="notch"> </div>
          <div style="display: inherit;"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div> </div>
          <button class="remote-button keyboard-button teal" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>


          <div> </div>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <div></div>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["AF4"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderfiretvlogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

        </div>

      </ha-card>
    `;
    }


    // Render Amazon Fire Remote Style AF5
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF5' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body">

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="notch"> </div>
          <div style="display: inherit;"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div> </div>
          <button class="remote-button keyboard-button teal" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <div> </div>
          <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-up"></ha-icon>
          </button>

          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>
          <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-down"></ha-icon>
          </button>

          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>
          <button class="remote-button" id="settings-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:cog"></ha-icon>
          </button>
          <button class="remote-button" id="app-switch-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:file-multiple-outline"></ha-icon>
          </button>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["AF5"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderfiretvlogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Amazon Fire Remote Style AF6
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AF6' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body AF6">

          ${drawDeviceName(this, this._config, 'top')}

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="notch"> </div>
          <button class="remote-button" id="headset-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:headphones"></ha-icon>
          </button>

          <div> </div>
          <button class="remote-button keyboard-button teal" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>
          <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-up"></ha-icon>
          </button>

          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <button class="remote-button" id="settings-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:cog"></ha-icon>
          </button>
          <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-down"></ha-icon>
          </button>

          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>
          <button class="remote-button" id="programmable-one-button" @pointerdown=${this.buttonDown}>
            1
          </button>
          <button class="remote-button" id="programmable-two-button" @pointerdown=${this.buttonDown}>
            2
          </button>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["AF6"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderfiretvlogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }

    // Render Amazon Fire Remote Style AFJTV or AFXF2
    function renderBrandLogo(style) {
      if (style == 'AFJTV') {
        return html`
                <div class="three-col-span jvcbrandlogo">
              <svg xmlns="http://www.w3.org/2000/svg" width="936" height="372" viewBox="0 0 936 372" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#adadad" fill-rule="nonzero"><path d="M421 368h101L638 3h-91l-76 237L396 3h-92zm514-81v-61h-87v61H741V83h107v61h87V67h0c0-8-1-16-2-24-3-21-21-38-42-42-7-1-15-1-22-1H721c-8 0-15 0-22 1-21 4-39 21-42 42-1 8-2 16-2 24v236c0 8 1 16 2 24 3 22 21 38 42 42 7 1 14 1 22 1h148c7 0 15 0 22-1 21-4 39-20 42-42 1-8 2-16 2-24h0zM0 288v-70h86v70h108V3h86v301c0 8-1 15-2 23-3 22-21 39-42 42-7 1-15 1-22 1H66c-8 0-15 0-22-1-21-3-39-20-42-42-1-8-2-15-2-23h0zm0 0"/></svg>
          </div>`;
      }
      if (style == 'AFXF2') {
        return html`
          <div class="three-col-span xf2brandlogo">
            <svg xmlns="http://www.w3.org/2000/svg" width="969" height="577" viewBox="0 0 969 577" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path d="M541 1c-19 0-38 3-50 14-13 12-17 30-17 53 0 22 4 39 16 51s32 15 51 15 39-2 51-14 17-30 17-52c0-23-5-40-17-52S560 1 541 1zm29 98c-6 8-19 9-29 9s-22-1-29-9c-7-7-7-18-7-31 0-14 0-24 7-32s18-9 29-9c12 0 23 1 29 9 7 8 8 18 8 32 0 13-1 24-8 31zM275 3h-27c-1 0-2 1-2 1s-1 1-1 2v124l1 1c0 1 1 1 2 1h27c1 0 2-1 2-2V6c0-2-1-3-2-3zM160 67l49-60V5c0-1-1-2-2-2h-35l-2 2-32 42-31-42c0-1-1-2-2-2H70c-1 0-1 1-2 2v2l49 61-49 61v2c1 0 1 1 2 1h35c1 0 2-1 2-1l33-43 31 43s1 1 2 1h34c1 0 2-1 2-1v-2zm663-54C812 3 794 1 780 1c-19 0-31 4-38 8h-5c-7-4-19-8-39-8-14 0-32 1-43 11-9 7-11 17-11 38v80l1 1 1 1h28l1-1c1 0 1-1 1-1V64c0-12-1-24 2-29 2-3 5-7 20-7 17 0 22 1 24 9 1 2 1 5 1 7v86l1 1s1 1 2 1h27l1-1c1 0 1-1 1-1V44c0-2 0-5 1-7 3-8 7-9 25-9 14 0 18 4 19 7 3 5 3 17 3 29v66 1c1 1 1 1 2 1h27c1 0 2-1 2-2V55c0-22-1-33-11-42zm-390 7C420 3 397-2 374-1c-16 1-31 3-45 8-3 1-2 3-3 5v21c0 2 3 3 5 2 12-4 25-7 38-9 14-1 33 0 38 8 2 4 2 10 3 16-12-1-23-2-35-1-10 0-29 1-40 7-9 5-15 9-17 17-3 7-3 14-3 22 2 15 7 22 14 27 11 8 25 12 54 12 38-1 48-13 53-22 9-15 7-39 7-53 0-6-1-26-10-39zm-25 79c-4 7-17 9-24 9-14 0-25 0-31-3-5-3-8-8-8-13-1-5-1-8 2-10 5-7 18-8 31-9 11 0 22 1 32 2 0 10 0 20-2 24zM907 3h-28l-1 1c-1 0-1 1-1 2v124s0 1 1 1c0 1 1 1 1 1h28s1 0 1-1l1-1V6c0-1-1-2-1-2l-1-1z" stroke="none" fill="#000" fill-rule="nonzero"/><path fill="none" d="M4 210h960" stroke-width="9"/><path d="M667 497c6 7-6 38-12 52-1 4 2 6 6 2 24-20 31-63 26-69s-48-12-74 7c-4 2-4 6 1 6 15-2 47-6 53 2m-19 21c-45 34-112 52-169 52-80 0-152-30-206-79-4-4-1-9 4-6 59 34 132 55 207 55 51 0 106-11 158-32 7-4 14 5 6 10m45-70c-1 1-3 0-4 0-1-1-2-3-3-5l-38-97c-1-1-1-2-2-2v-3c0-2 1-3 3-3h13c2 0 4 1 5 1 0 1 1 2 2 5l30 85 30-85c1-3 2-4 3-5 1 0 3-1 4-1h12c2 0 4 1 4 3 0 1-1 2-1 3 0 0-1 1-1 2l-38 97c-1 2-2 4-3 5-2 0-3 1-5 0zm-80 2c-21 0-31-10-31-31v-64h-16c-3 0-4-1-4-4v-6c0-1 0-2 1-3 0 0 2-1 4-1l15-2 3-27c1-3 2-4 5-4h9c3 0 4 1 4 4v26h29c2 0 4 2 4 5v8c0 3-2 4-4 4h-29v63c0 5 1 9 4 11 2 3 6 4 12 4 3 0 6-1 10-1 3-1 4-1 5-1s2 0 2 1c1 0 1 2 1 3v6c0 1 0 3-1 4s-2 2-4 2c-6 2-13 3-19 3m-104-66c0-1 1-3 1-6a32.21 32.21 0 0 0-7-20c-4-4-10-6-18-6-9 0-16 2-21 8-5 5-8 13-9 24zm-21 68c-17 0-31-5-40-15s-14-24-14-43 5-33 14-43 22-16 38-16c14 0 25 4 32 12s11 19 11 33c0 5 0 9-1 14 0 2-1 3-1 4h-4-68c0 13 4 22 9 28 6 6 15 9 28 9 4 0 8 0 12-1 5-1 10-2 15-4h3c1-1 1-1 2-1 2 0 3 2 3 4v6c0 2-1 3-1 4-1 1-2 2-4 3-5 2-10 3-15 4-6 1-12 2-19 2m-120-3c-3 0-4-2-4-5V343c0-3 1-4 4-4h10c1 0 2 0 3 1 1 0 2 1 2 3l1 12c4-4 8-8 11-10 7-5 15-7 23-7h5c3 0 4 2 4 4v12c0 2-1 4-4 4-1 0-2-1-4-1h-4c-11 0-21 4-30 11v76c0 3-1 5-4 5zm-49 0c-3 0-5-2-5-5V343c0-3 2-4 5-4h12c3 0 5 1 5 4v101c0 3-2 5-5 5zm6-130c-4 0-7-1-10-3-2-3-4-6-3-10 0-4 1-7 3-9 3-3 6-4 10-4s8 1 10 4c2 2 3 5 3 9 1 4-1 7-3 10-3 2-6 3-10 3m-80 130c-3 0-5-2-5-5v-88h-16c-3 0-4-2-4-5v-5c0-2 0-3 1-3 1-1 2-2 4-2l15-2v-18c0-24 12-36 35-36 6 0 11 1 18 2 1 1 2 1 3 2s1 3 1 5v6c0 2-1 4-3 4s-4-1-6-1-5-1-8-1c-7 0-11 2-14 4-3 3-4 7-4 13v20h29c3 0 5 1 5 4v8c0 3-2 5-5 5h-29v88c0 3-2 5-4 5z" stroke="none" fill="#000" fill-rule="nonzero"/></svg>
          </div>`;
      }
    }

    if ( getDeviceAttribute('defaultRemoteStyle') == 'AFJTV' ||  getDeviceAttribute('defaultRemoteStyle') == 'AFXF2') {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body ${getDeviceAttribute('defaultRemoteStyle')}">

          ${drawDeviceName(this, this._config, 'top')}

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="notch"> </div>
          <div></div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-u-left-top"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home-outline"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>

          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            GUIDE
          </button>
          <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-up"></ha-icon>
          </button>

          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>
          <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-down"></ha-icon>
          </button>

          <button class="remote-button digit-pad-button" id="num1-button" @pointerdown=${this.buttonDown}>1</button>
          <button class="remote-button digit-pad-button" id="num2-button" @pointerdown=${this.buttonDown}>2</button>
          <button class="remote-button digit-pad-button" id="num3-button" @pointerdown=${this.buttonDown}>3</button>

          <button class="remote-button digit-pad-button" id="num4-button" @pointerdown=${this.buttonDown}>4</button>
          <button class="remote-button digit-pad-button" id="num5-button" @pointerdown=${this.buttonDown}>5</button>
          <button class="remote-button digit-pad-button" id="num6-button" @pointerdown=${this.buttonDown}>6</button>

          <button class="remote-button digit-pad-button" id="num7-button" @pointerdown=${this.buttonDown}>7</button>
          <button class="remote-button digit-pad-button" id="num8-button" @pointerdown=${this.buttonDown}>8</button>
          <button class="remote-button digit-pad-button" id="num9-button" @pointerdown=${this.buttonDown}>9</button>

          <button class="remote-button digit-pad-button" id="subtitle-button" @pointerdown=${this.buttonDown}>SUBT</button>
          <button class="remote-button digit-pad-button" id="num0-button" @pointerdown=${this.buttonDown}>0</button>
          <button class="remote-button digit-pad-button" id="live-button" @pointerdown=${this.buttonDown}>LIVE</button>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["AFJTV"])}

          <div class="three-col-span colorButtons">
              <button class="remote-button" id="red-button" @pointerdown=${this.buttonDown}>
                <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="red" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="green-button" @pointerdown=${this.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="green" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="yellow-button" @pointerdown=${this.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="yellow" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="blue-button" @pointerdown=${this.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="#1e90ff" stroke="none" r="280"/></svg>
              </button>
          </div>

          ${renderBrandLogo(getDeviceAttribute('defaultRemoteStyle'))}

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    function renderHomaticsExtras(remote, style){
      if (style == 'HO1' || style == 'HO2') { 
        return 
      };
      return html`
          <button class="remote-button digit-pad-button" id="num1-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-1"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num2-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-2"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num3-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-3"></ha-icon>
          </button>

          <button class="remote-button digit-pad-button" id="num4-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-4"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num5-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-5"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num6-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-6"></ha-icon>
          </button>

          <button class="remote-button digit-pad-button" id="num7-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-7"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num8-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-8"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num9-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-9"></ha-icon>
          </button>

          <button class="remote-button digit-pad-button" id="subtitle-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:subtitles-outline"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="num0-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:numeric-0"></ha-icon>
          </button>
          <button class="remote-button digit-pad-button" id="info-button" @pointerdown=${remote.buttonDown}>
            <ha-icon icon="mdi:information-slab-circle-outline"></ha-icon>
          </button>

          <div class="three-col-span colorButtons">
              <button class="remote-button" id="red-button" @pointerdown=${remote.buttonDown}>
                <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="red" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="green-button" @pointerdown=${remote.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="green" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="yellow-button" @pointerdown=${remote.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="yellow" stroke="none" r="280"/></svg>
              </button>
              <button class="remote-button" id="blue-button" @pointerdown=${remote.buttonDown}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="560" height="560" viewBox="0 0 560 560" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><circle cx="280" cy="280" fill="#1e90ff" stroke="none" r="280"/></svg>
              </button>
          </div>
      `;

    }

    // Render Homatics Remote Style HO1, HO2, HO3, HO4
    if ( ['HO1', 'HO2', 'HO3', 'HO4'].includes(getDeviceAttribute('defaultRemoteStyle'))) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body homatics-remote-body ${getDeviceAttribute('defaultRemoteStyle')}">

          ${drawDeviceName(this, this._config, 'top')}

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="micNLight">
            <div class="activityLight"> </div>
            <div class="micHole"> </div>
          </div>
          <button class="remote-button" id="input-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:import"></ha-icon>
          </button>

          ${renderHomaticsExtras(this, getDeviceAttribute('defaultRemoteStyle'))}

          <button class="remote-button" id="bookmark-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:bookmark-outline"></ha-icon>
          </button>
          <button class="remote-button keyboard-button dark" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <button class="remote-button" id="settings-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:cog-outline"></ha-icon>
          </button>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}> </button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button dark${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home"></ha-icon>
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>

          <div class="volumeChannelSection">
            <div id="volume-up-button-container">
              <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:plus"></ha-icon>
              </button>
              <svg id="voltext" xmlns="http://www.w3.org/2000/svg" width="128" height="52" viewBox="0 0 128.413 51.545" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><g fill="#000" stroke="none" fill-rule="nonzero"><path d="M38 1h6L25 50h-7L0 1h8l14 40L38 1z"/><use href="#DwyP"/><path d="M129 43v7H95V1h7v42h27z"/><use href="#DwyP"/></g><defs ><path id="DwyP" d="M90 26q0 10-4 17-6 9-18 9-12 0-17-9-5-7-5-17 0-10 5-17 6-9 17-9 12 0 18 9 4 7 4 17zm-6 0q0-8-3-13-5-8-13-8-8 0-12 8-3 5-3 13 0 7 3 13 4 7 12 7 8 0 12-7 4-6 4-13z"/></defs></svg>
            </div>
            <div> </div>
            <div id="channel-up-button-container">
              <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:chevron-up"></ha-icon>
              </button>
              <svg id="chtext" xmlns="http://www.w3.org/2000/svg" width="85" height="52" viewBox="0 0 85.475 51.61" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#000" fill-rule="nonzero"><path d="M36 40l4 4q-3 3-7 5-5 3-10 3-13 0-18-9-5-7-5-17Q0 15 5 9q5-9 18-9 5 0 10 2 4 2 7 5l-4 5q-6-7-13-7-9 0-13 8-3 5-3 13 0 8 3 13 4 7 13 7 7 0 13-6zM86 1v49h-7V29H57v21h-7V1h7v21h22V1h7z"/></svg>
            </div>
            <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:minus"></ha-icon>
            </button>
            <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:volume-mute"></ha-icon>
            </button>
            <svg id="soundeqtext" xmlns="http://www.w3.org/2000/svg" width="317" height="60" viewBox="0 0 316.555 59.605" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#000" fill-rule="nonzero"><path d="M34 37q0 7-4 11-5 4-13 4-5 0-9-3-5-2-8-5l4-4q7 6 14 6 4 0 7-2 2-3 2-6 0-3-2-5-2-2-6-3-1-1-5-3-6-2-8-5-4-4-4-9Q2 7 7 3q4-3 12-3 4 0 8 2 4 2 7 5l-4 4q-6-6-13-6-3 0-6 3-2 2-2 5 0 5 8 8 2 1 6 3 5 2 8 5 3 3 3 8zm48-11q0 10-4 17-6 9-18 9-12 0-17-9-5-7-5-17 0-10 5-17 6-9 17-9 12 0 18 9 4 7 4 17zm-6 0q0-8-3-13-5-8-13-8-8 0-12 8-3 5-3 13 0 7 3 13 4 7 12 7 8 0 12-7 4-6 4-13zm49-25v31q0 19-18 19-11 0-16-5-4-4-4-13V1h7v31q0 7 2 10 3 4 11 4 7 0 10-5 2-4 2-11V1h6zm44 0v49h-7l-24-38v3 35h-6V1h7l24 37v-2V1h6zm47 24q0 25-25 25h-15V1h14q15 0 21 7 5 5 5 17zm-7 1q0-10-3-14-4-6-15-6h-8v38h8q10 0 15-5 3-5 3-13zm60 18v6h-33V1h29v6h-22v14h20v6h-20v17h26zm47-18q0 19-15 25 6 3 10 3 2 0 3-1v6q-1 1-3 1-12 0-19-8-11-1-16-10-4-7-4-16 0-10 5-17 6-9 17-9 12 0 18 9 4 7 4 17zm-6 0q0-8-3-13-5-8-13-8-8 0-12 8-3 5-3 13 0 7 3 13 4 7 12 7 8 0 13-7 3-6 3-13z"/></svg>
            <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:chevron-down"></ha-icon>
            </button>
          </div>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["ON1"])}

          <div class="homaticsLogo">
            <svg xmlns="http://www.w3.org/2000/svg" width="590" height="289" viewBox="0 0 590 289" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="none" fill-rule="evenodd" stroke-width="18"><path d="M99 272H9V157L154 17l143 140M152 277V160l73-73m-21 188h185"/><path d="M247 65l50-48 70 70-70 70v118"/><path d="M439 275l-2-116-73-74m25-23l50-47 140 142v115h-90"/></svg>
          </div>


          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }



    // Render NVIDIA Shield Remote Style NS1
    if ( getDeviceAttribute('defaultRemoteStyle') == 'NS1' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="shield-remote-body ns1-body">

          <div class="shieldNotch"> </div>

          <div class="two-col-span"> ${drawDeviceName(this, this._config, 'top')} </div>

          <div class="dpadContainer shieldDpad">
            <button class="centerbutton centerbuttonShield" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton dpadbuttonShield" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>


          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-left-outline"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:circle-outline"></ha-icon>
          </button>

          <div class="two-col-span">
            <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:keyboard-outline"></ha-icon>
            </button>
          </div>

          <div class="ns1-wings">
            <div id="wingL"> </div>
            <div id="ns1spine">
              <button class="ns1volume" id="volume-up-button" @pointerdown=${this.buttonDown}></button>
              <button class="ns1volume" id="volume-down-button" @pointerdown=${this.buttonDown}></button>
            </div>
            <div id="wingR"> </div>
          </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render NVIDIA Shield Remote Style NS2
    if ( getDeviceAttribute('defaultRemoteStyle') == 'NS2' ) {
    return html`
      <ha-card>

      ${cssVars}

        <div class="shield-remote-body">

          <div class="shieldNotch notchtall"> </div>

          <div class="two-col-span"> ${drawDeviceName(this, this._config, 'top')} </div>

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <button class="remote-button" id="hamburger-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu"></ha-icon>
          </button>


          <div class="dpadContainer shieldDpad">
            <button class="centerbutton centerbuttonShield" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton dpadbuttonShield" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton dpadbuttonShield" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>


          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:menu-left"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:circle"></ha-icon>
          </button>

          <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:fast-forward"></ha-icon>
          </button>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>

          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button" id="volume-up-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-high"></ha-icon>
          </button>

          <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:rewind"></ha-icon>
          </button>
          <button class="remote-button" id="volume-down-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-medium"></ha-icon>
          </button>

          ${drawAppLaunchButtons(this, this._config, 2, appButtonMax["NS2"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

        </div>

      </ha-card>
    `;
    }


    // Render onn. remote style 1
    if ( getDeviceAttribute('defaultRemoteStyle') == 'ON1' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body ON1">

          ${drawDeviceName(this, this._config, 'top')}

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="micNLight">
            <div class="activityLight"> </div>
            <div class="micHole"> </div>
          </div>
          <button class="remote-button" id="input-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:import"></ha-icon>
          </button>

          <button class="remote-button" id="profile-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:account"></ha-icon>
          </button>
          <button class="remote-button keyboard-button dark" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <button class="remote-button" id="settings-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:cog"></ha-icon>
          </button>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}> </button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button dark${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home"></ha-icon>
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>

          <div class="volumeChannelSection">
            <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:plus"></ha-icon>
            </button>
            <div> </div>
            <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:chevron-up"></ha-icon>
            </button>

            <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:minus"></ha-icon>
            </button>
            <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:volume-mute"></ha-icon>
            </button>
            <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:chevron-down"></ha-icon>
            </button>
          </div>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["ON1"])}

          <div class="onnLogo">
            <svg xmlns="http://www.w3.org/2000/svg" width="1667" height="465" viewBox="0 0 1667 465" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#393939" fill-rule="nonzero"><path d="M237 0C106 0 0 104 0 232s106 232 237 232 237-104 237-232S368 0 237 0zm0 325c-50 0-91-42-91-93s41-93 91-93c51 0 92 42 92 93s-41 93-92 93zm711-152v277H801V207v-1-1c-1-37-28-67-62-67h-8c-38 0-70 30-70 68v1 243H514V15h147v36c14-15 31-27 49-36 19-8 39-13 60-13h22c20 0 41 4 60 13 56 26 96 87 96 158zm489 0v277h-147V207v-1-1c-1-37-28-67-62-67h-8c-38 0-70 30-70 68v1 243h-147V15h147v36c14-15 31-27 49-36 19-8 39-13 60-13h22c20 0 41 4 60 13 56 26 96 87 96 158zm44 199c0-50 41-91 93-91 51 0 92 41 92 91s-41 91-92 91c-52 0-93-41-93-91z"/></svg>
          </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render onn. remote style 2
    if ( getDeviceAttribute('defaultRemoteStyle') == 'ON2' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body ON2">

          ${drawDeviceName(this, this._config, 'top')}

          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div class="micNLight">
            <div class="activityLight"> </div>
            <div class="micHole"> </div>
          </div>
          <button class="remote-button" id="magic-star-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:star"></ha-icon>
          </button>

          <button class="remote-button" id="profile-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:account"></ha-icon>
          </button>
          <button class="remote-button keyboard-button light" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <button class="remote-button" id="settings-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:cog"></ha-icon>
          </button>

          <div class="dpadContainer">
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}> </button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}> </button>
            </div>
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button light${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home"></ha-icon>
          </button>
          <button class="remote-button" id="tv-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:television-classic"></ha-icon>
          </button>

          <div class="volumeChannelSection">
            <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:plus"></ha-icon>
            </button>
            <div> </div>
            <button class="remote-button round-top" id="channel-up-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:chevron-up"></ha-icon>
            </button>

            <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:minus"></ha-icon>
            </button>
            <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:volume-mute"></ha-icon>
            </button>
            <button class="remote-button round-bottom" id="channel-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:chevron-down"></ha-icon>
            </button>
          </div>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["ON2"])}

          <div class="onnLogo">
            <svg xmlns="http://www.w3.org/2000/svg" width="1667" height="465" viewBox="0 0 1667 465" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#393939" fill-rule="nonzero"><path d="M237 0C106 0 0 104 0 232s106 232 237 232 237-104 237-232S368 0 237 0zm0 325c-50 0-91-42-91-93s41-93 91-93c51 0 92 42 92 93s-41 93-92 93zm711-152v277H801V207v-1-1c-1-37-28-67-62-67h-8c-38 0-70 30-70 68v1 243H514V15h147v36c14-15 31-27 49-36 19-8 39-13 60-13h22c20 0 41 4 60 13 56 26 96 87 96 158zm489 0v277h-147V207v-1-1c-1-37-28-67-62-67h-8c-38 0-70 30-70 68v1 243h-147V15h147v36c14-15 31-27 49-36 19-8 39-13 60-13h22c20 0 41 4 60 13 56 26 96 87 96 158zm44 199c0-50 41-91 93-91 51 0 92 41 92 91s-41 91-92 91c-52 0-93-41-93-91z"/></svg>
          </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    function renderRokuPowerRow(remote, style){
      if(style=='RVR') {
        return html`
            <div class="powerRow">
              <div class="micRow"> </div>
              <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${remote.buttonDown}>
                <ha-icon icon="mdi:power"></ha-icon>
              </button>
              <div> </div>
            </div>`;
      }
      else {
        return html`
            <div class="powerRow">
              <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${remote.buttonDown}>
                <ha-icon icon="mdi:power"></ha-icon>
              </button>
            </div>`;
      }
    }

    function renderRokuDPad(remote) {
      return html`
          <div class="rokuDPadContainer">
              <div> </div>
              <button id="up-button" @pointerdown=${remote.buttonDown}>
                  <ha-icon icon="mdi:chevron-up"></ha-icon>
              </button>
              <div> </div>
              <button id="left-button" @pointerdown=${remote.buttonDown}>
                  <ha-icon icon="mdi:chevron-left"></ha-icon>
              </button>
              <button id="center-button" @pointerdown=${remote.buttonDown}>
                <div class="okCircle">
                    OK
                </div>
              </button>
              <button id="right-button" @pointerdown=${remote.buttonDown}>
                  <ha-icon icon="mdi:chevron-right"></ha-icon>
              </button>
              <div> </div>
              <button id="down-button" @pointerdown=${remote.buttonDown}>
                  <ha-icon icon="mdi:chevron-down"></ha-icon>
              </button>
              <div> </div>
          </div>`;
    }

    function renderRokuBackHomeRow(remote) {
      return html`
          <div class="backHomeRow">
            <button class="remote-button" id="back-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:arrow-left"></ha-icon>
            </button>
            <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:home-outline"></ha-icon>
            </button>
          </div>`;
    }

    function renderRokuReplayOptionsRow(remote, style) {
      var middleButton = html `<button class="remote-button" id="keyboard-button" @pointerdown=${remote.buttonDown}>
                                <ha-icon icon="mdi:keyboard-outline"></ha-icon>
                              </button>`;
      if (style=='RHR'|| style=='RWR') {
        var middleButton = html `<button class="remote-button" id="sleep-button" @pointerdown=${remote.buttonDown}>
                                <ha-icon icon="mdi:moon-waxing-crescent"></ha-icon>
                              </button>`;
      }
      if (style=='RSR' || style=='RTR') { middleButton = '' };
      return html`
          <div class="replayVoiceOptionsRow">
            <button class="remote-button" id="replay-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:restore"></ha-icon>
            </button>
            ${middleButton}
            <button class="remote-button" id="options-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:asterisk"></ha-icon>
            </button>
          </div>`;
    }

    function renderRokuScrubRow(remote) {
      return html`
          <div class="scrubRow">
            <button class="remote-button" id="rewind-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:rewind"></ha-icon>
            </button>
            <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:play-pause"></ha-icon>
            </button>
            <button class="remote-button" id="fastforward-button" @pointerdown=${remote.buttonDown}>
              <ha-icon icon="mdi:fast-forward"></ha-icon>
            </button>
          </div>`;
    }

    function renderRokuTag() {
      return html`<div class="rokuTag">
            <svg xmlns="http://www.w3.org/2000/svg" width="954" height="298" viewBox="0 0 954 298" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#adadad" fill-rule="nonzero"><path d="M259.3 291.2h-88l-70-97H77.7v97H0V0h111.2c64 0 116.5 43.6 116.5 97.3 0 32.7-20 62-50.6 79.8l82.2 114.2M150 97.2c.1-13-5-25.3-14-34.5-9-9-21.5-14.3-34.4-14.4h-24v97.4h24c26.7-.1 48.3-21.8 48.4-48.5z"/><path d="M466.4 177a119 119 0 0 1-203.3 85.2c-34.2-34-44.6-85.3-26.2-130A119 119 0 0 1 431.3 93a119 119 0 0 1 35.1 84.1M347 114.7c-20.6 0-38 28-38 62.4 0 34.5 17.4 62.4 38 62.4 21 0 38.4-28 38.4-62.4S368 114.7 347 114.7zm301.6-51.5l-89.4 89.5V63h-77.7v228h77.7v-92.5l93.4 92.5h97.6L631.6 172.3 730 74v135.5c0 45 27 86.3 95 86.3a108 108 0 0 0 76.3-34.8l35 30h16.5V63h-77.5v147.6c-8.7 15.3-21 25-39.7 25-19.2 0-28-11.4-28-47.6V63z"/></svg></div>`;
      }

    // Render Roku Hisense Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RHR' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RHR">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuPowerRow(this, 'RHR')}
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this, "RHR")}
          ${renderRokuScrubRow(this)}
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["RHR"])}
          <div class="rokuBrandLogo">
              <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1736" height="144" viewBox="0 0 1736 144" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><g fill="#b9b9b9" stroke="none"><path d="M1226 85c0 23-14 44-35 53-22 9-47 4-63-12-17-16-22-41-13-62 9-22 30-36 53-36 16 0 31 6 41 17 11 10 17 25 17 40m-58-30c-10 0-18 14-18 30 0 17 8 30 18 30s19-13 19-30c0-16-9-30-19-30zm145-25l-43 43V30h-37v110h37V95l45 45h47l-57-57 47-48v65c0 22 13 42 46 42 16 0 30-9 37-17l17 15h8V30h-38v71c-4 7-10 12-19 12s-13-5-13-23V30z" fill-rule="nonzero"/><path d="M1484 32h41v106h32V32h41V3l54 136h29l54-137h-35l-33 90-34-90h-149M917 71c0-11 9-20 20-20s20 9 20 20-9 20-20 20-20-9-20-20z"/><g fill-rule="nonzero"><path d="M1126 140h-43l-33-47h-12v47h-37V0h53c31 0 57 21 57 47 0 16-10 30-25 38l40 55m-53-93c0-6-2-12-7-17-4-4-10-7-16-7h-12v47h12c13 0 23-10 23-23zM158 1l-11 137h-43l5-61H48l-5 61H0L11 1h31c4 0 11 0 11 9l-3 39h61l4-48zm545 78c19 8 39 17 36 35-3 21-33 25-58 25-2 0-4-1-6-1-33-1-50-3-50-3l1-22s24 4 46 5c12 0 21-1 21-5 1-4-6-6-19-11l-11-5c-14-6-37-14-36-33s24-25 37-27c8-1 16-1 28-1 25 0 46 5 46 5l-2 21s-22-5-45-5c-14 0-19 1-20 4-1 4 7 7 17 12l15 6M210 1c7 0 9 3 9 9 0 2-2 17-2 17h-42l2-26h33m7 37l-8 100h-42l8-100z"/><path d="M574 72c0-14-10-14-14-14-11 0-25 2-25 2l-5 78h-39l6-96s31-4 55-5h9c10 0 17 1 18 1 15 1 36 3 34 33l-4 67h-40l5-66"/><use xlink:href="#oug9"/><use xlink:href="#oug9" x="-395"/><path d="M307 79l-15-7c-10-4-18-7-17-11 1-3 6-4 20-4 23 0 45 5 45 5l2-21s-21-5-46-5c-12 0-20 0-28 1-13 2-36 8-37 27s22 28 36 33l11 5c13 5 20 7 19 11 0 4-9 5-21 5-22-1-46-5-46-5l-1 22s17 2 50 3h6c25 0 55-3 58-24 3-19-17-27-36-35"/></g></g><defs ><path id="oug9" d="M874 96c8-48-34-58-44-59-4-1-8-1-12-1-45 0-67 28-69 51-2 21 6 52 72 52 24 0 39-3 46-5 1-5 2-14 3-21-3 1-23 5-44 5h-2c-30-1-36-15-36-22v-1zm-84-19c2-11 10-22 27-22 25 1 23 22 23 22z"/></defs></svg>
          </div>
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }

    // Render Roku Simple Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RSR' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RSR">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this, 'RSR')}
          ${renderRokuScrubRow(this)}
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["RSR"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderRokuTag()}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }

    // Render Roku TCL Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RTR' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RTR">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuPowerRow(this, 'RTR')}
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this, "RTR")}
          ${renderRokuScrubRow(this)}
          ${drawAppLaunchButtons(this, this._config, 1, appButtonMax["RTR"])}
          <div class="rokuBrandLogo">
              <svg xmlns="http://www.w3.org/2000/svg" width="1324" height="145" viewBox="0 0 1324 145" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#b9b9b9" fill-rule="evenodd"><path d="M0 45h52v93h47V45h52V7H0v38zm242 66c-10 0-18-3-25-9-7-7-12-16-12-29v-2c0-13 5-23 12-29 7-7 15-10 25-10 26 0 31 15 33 25h41c-1-20-10-34-24-43-13-9-28-14-49-14-25 0-43 6-58 18-15 13-23 33-23 53v1c0 22 7 39 22 53 14 13 35 19 58 18 21 0 39-4 51-14 13-10 22-24 23-43h-41c-1 8-6 25-33 25m144-9V7h-45v131h118v-36h-73z" fill-rule="nonzero"/><path d="M1072 32h41v106h32V32h41V3l54 136h29l54-137h-35l-33 90-34-90h-149"/><g fill-rule="nonzero"><path d="M714 140h-43l-33-47h-12v47h-37V0h53c31 0 57 21 57 47 0 16-10 30-25 38l40 55m-53-93c0-6-2-12-7-17-4-4-10-7-16-7h-12v47h12c13 0 23-10 23-23z"/><path d="M814 85c0 23-14 44-35 53-22 9-47 4-63-12-17-16-22-41-13-62 9-22 30-36 53-36 16 0 31 6 41 17 11 10 17 25 17 40m-58-30c-10 0-18 14-18 30 0 17 8 30 18 30s19-13 19-30c0-16-9-30-19-30zm145-25l-43 43V30h-37v110h37V95l45 45h47l-57-57 47-48v65c0 22 13 42 46 42 16 0 30-9 37-17l17 15h8V30h-38v71c-4 7-10 12-19 12s-13-5-13-23V30z"/></g><path d="M505 71c0-11 9-20 20-20s20 9 20 20-9 20-20 20-20-9-20-20z"/></svg>
          </div>
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }

    // Render Roku Westinghouse Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RWR' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RWR">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuPowerRow(this, 'RWR')}
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this, "RWR")}
          ${renderRokuScrubRow(this)}
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["RWR"])}
          <div class="rokuBrandLogo">
              <svg xmlns="http://www.w3.org/2000/svg" width="996" height="448" viewBox="0 0 996 448" stroke="none" stroke-linecap="round" stroke-linejoin="round" fill="#b9b9b9" fill-rule="evenodd"><path d="M643 320h47v122h37V320h46v-33l62 156h33l62-157h-40l-38 103-39-103H643"/><g fill-rule="nonzero"><path d="M233 443h-49l-38-54h-14v54H90V283h61c35 0 65 24 65 54 0 18-12 34-29 43l46 63m-61-106c0-7-2-14-8-20-4-4-11-8-18-8h-14v54h14c15 0 26-11 26-26z"/><path d="M347 380c0 27-16 51-40 61-25 10-54 4-72-14-20-18-25-47-15-71 10-25 34-41 61-41 17 0 34 7 47 19 12 12 19 29 19 46m-66-34c-12 0-21 16-21 34 0 20 9 35 21 35 11 0 21-15 21-35 0-18-10-34-21-34zm166-29l-50 49v-49h-42v126h42v-51l52 51h54l-66-65 54-55v74c0 26 15 48 53 48 18 0 34-10 42-19l20 17h9V317h-44v82c-4 8-11 13-21 13-11 0-15-5-15-26v-69z"/></g><path d="M484 247c0-13 10-23 23-23s23 10 23 23-10 23-23 23-23-10-23-23z"/><path d="M374 1c6-2 13 0 16 5 3 6 1 13-4 16-7 4-16 2-19-5-3-6 1-14 7-16zM0 2h25c4 32 9 63 14 95L56 2h26l17 95 15-95h24l-25 151H89L69 48 50 153H26L0 2zm582 151V2h23v43c3-5 7-9 13-11s13-2 19 0c7 3 12 9 15 15 2 5 2 9 2 14v90h-22V68c0-5-1-10-4-13-4-4-10-3-15-2-5 2-8 8-8 13v87h-23zM317 14h20c1 7 0 14 1 21h17v20h-17v68c0 4 1 8 2 12 1 6 4 13 9 18h-24c-2-3-4-6-5-10-2-5-4-10-3-15-1-24 0-49 0-73h-52c-5 0-10 2-13 6-2 5-2 11 2 15 2 3 5 6 9 8 7 4 14 7 21 11 6 3 11 8 14 13 3 7 3 14 3 21-1 7-5 14-11 19-8 6-19 7-28 7-14-1-26-9-32-21-3-7-4-14-4-21h22c0 6 1 12 5 17s11 7 18 5c4-2 7-7 7-12s-4-9-9-12l-22-13c-5-4-10-8-14-13-4-7-5-15-4-23s6-16 13-20c7-5 16-7 25-7h50V14zm235 34c-1-7 3-14 10-15s14 5 14 12c-1 7-7 12-14 11-3-1-5-2-7-4 2 7 3 14 3 22s0 16-2 24c-1 6-4 12-9 17-5 4-12 6-19 7s-15 0-22-3v16h35c6 0 12 0 18 3 5 2 8 6 10 10 3 6 4 13 3 19s-4 12-9 16c-6 5-14 6-21 6h-31c-7-1-14-1-18-6-5-5-4-12-4-19 2-6 9-10 15-10-6-1-11-4-14-9-2-6-2-13 2-19 3-4 8-7 13-8-5-3-10-8-12-13-3-8-4-17-4-25s0-17 2-25c2-6 5-11 9-14 5-4 12-6 18-6 8-1 15-1 22 2 5 2 9 6 12 11m-32 5a10.85 10.85 0 0 0-8 8c-3 6-2 14-2 21 0 6 0 12 3 17 4 7 15 8 19 2 3-4 4-9 5-13 1-7 1-14 0-20-1-5-2-9-5-12-3-4-8-4-12-3m-14 100v18h36c3 0 6 0 9-1 5-3 6-11 1-14-3-2-7-3-10-3h-36zM168 34c12-2 24-1 34 6 9 7 12 19 13 30v27h-51v20c0 4 1 9 5 13 3 3 8 4 12 4 4-1 7-3 9-6 2-5 2-11 2-16h23c0 6 0 12-2 19-2 9-8 17-17 21s-21 4-31 2c-9-2-17-10-20-19-6-16-5-34-5-52 0-11 0-24 6-34 4-9 13-14 22-15m-2 24c-3 6-3 13-3 20h29c0-7 0-15-4-21-4-8-18-7-22 1zm274-24c7-2 14-2 20 2 9 4 14 13 15 22 1 5 1 10 1 16v79h-22V71c0-6-2-12-7-16-4-3-10-2-14 1s-6 9-6 15v82h-22V35h21v10c3-5 8-9 14-11zm257 0c11-2 24 0 32 9 7 6 10 16 10 25v53c0 7-1 14-5 20-3 5-8 9-13 11-8 3-15 4-23 3s-15-4-21-10c-5-5-8-13-8-21V72c0-8 1-16 5-23 5-9 14-14 23-15m3 20c-5 1-8 5-9 10-2 7-1 14-1 21v32c0 5 1 11 6 15 4 3 11 3 16 0s6-9 6-15V71c0-5-1-10-4-14-4-4-9-4-14-3zm141-3c5-11 17-17 28-18 9-1 19 2 26 8 8 8 12 19 12 30h-22c0-6-2-13-7-16-6-4-16-1-18 6-1 3-1 6 1 9s5 6 9 8c7 4 13 8 20 12 6 4 12 9 15 16 3 5 4 12 4 18 0 8-3 16-9 22-7 7-17 9-27 9-9 1-18-2-25-9-9-8-13-21-13-34h21c0 6 2 12 6 16 3 5 9 7 15 6s10-7 9-13c-1-5-5-9-9-12-8-5-16-9-23-14-4-2-6-4-9-7-8-10-9-26-4-37zm97-14c7-3 16-4 23-4 8 0 16 3 22 8 8 8 11 19 12 30v26h-51v21c1 4 2 9 5 12s8 4 12 4c4-1 7-3 9-6 2-5 2-11 2-16h23c0 6 0 12-1 17-2 8-6 14-12 19s-15 7-23 7c-10 0-21-2-28-10-4-5-7-12-8-18-4-17-3-35-3-53 0-8 1-17 5-25 3-5 8-9 13-12m8 21c-3 6-3 13-3 20h29c0-7 0-15-4-21-4-8-18-7-22 1zM368 36h22v117h-22V36zm385-1h22v83c0 4 0 9 3 13 3 3 7 4 12 4 4-1 8-4 9-8 3-6 3-13 3-19V35h21v118h-21v-10c-3 4-7 7-11 9-7 3-15 4-21 2s-10-6-12-11c-4-8-5-17-5-25V35z" fill-rule="nonzero"/></svg>
          </div>
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }

    // Render Roku Voice Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RVR' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RVR">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuPowerRow(this, 'RVR')}
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this)}
          ${renderRokuScrubRow(this)}

          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["RVR"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderRokuTag()}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }

    // Render Roku Voice Remote Pro
    if ( getDeviceAttribute('defaultRemoteStyle') == 'RVRP' ) {
    return html`
      <ha-card>
      ${cssVars}
      <div class="roku-remote-body RVRP">
          ${drawDeviceName(this, this._config, 'top')}
          ${renderRokuPowerRow(this)}
          <div class="micRow"> </div>
          ${renderRokuBackHomeRow(this)}
          ${renderRokuDPad(this)}
          ${renderRokuReplayOptionsRow(this)}
          ${renderRokuScrubRow(this)}
          <div class="personalShortcutsRow">
            <button class="remote-button" id="programmable-one-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:numeric-1"></ha-icon>
            </button>
            <button class="remote-button" id="programmable-two-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:numeric-2"></ha-icon>
            </button>
          </div>
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["RVRP"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderRokuTag()}
          ${drawVibemoteVersionNumber(this, this._config)}
      </div>
      </ha-card>
    `;
    }


    // Render Xiaomi Remote 1
    if ( getDeviceAttribute('defaultRemoteStyle') == 'XM1' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body XM2">
          ${drawDeviceName(this, this._config, 'top')}

          <div> </div>
          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button${patchWallStatusClass}" id="patchwall-button" @pointerdown=${this.buttonDown}>
            <div class="mdiSubstituteIconWrapper">
              <svg class="mdiSubstitueIcon" xmlns="http://www.w3.org/2000/svg" width="850" height="850" viewBox="0 0 850 850" stroke="#000" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path d="M81.6 57.8C73.5 57.6 66 67.6 66 75l-.5 391.5c0 9.5 11 19.5 18.8 20.7-.3-.2 444.2.3 444.2.3 11-1.3 22.5-10 22.5-17.5l.5-395c0-9-4-18-19-18 .5-.4-447 .3-451.5.5m572.5-.5c-13.3 0-25 9-25 20v292c0 12 8 16 16 16h124c9 0 15-4 15-16V77c-1-10-8-20-20-20h-111m-.8 408c-23.2.2-20.7 2.7-20.7 55.2 0 55 2.5 50-25 50H473.5c-20 0-27.5 5-27.5 20v190c.5 12 12.5 20 38.6 19.7-1 .3 259 .3 259 .3 32.5 0 40-5 40-20v-297c0-13-5-18-22.5-18.5l-109.3.3M84 569.2c-14 0-18 6-18 18.5v192.5c5 30-7.5 20 270 20 20 0 30.5-7 30.5-19v-194c0-11-11-18-31-18h-258" stroke="none"/></svg>
            </div>
          </button>
          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:checkbox-blank-circle-outline"></ha-icon>
          </button>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["XM1"])}

          <div> </div>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <div> </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderXiaomiLogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Xiaomi Mi Remote
    if ( getDeviceAttribute('defaultRemoteStyle') == 'XM2' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="remote-body XM2">
          ${drawDeviceName(this, this._config, 'top')}

          <div> </div>
          <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:power"></ha-icon>
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>
          <div> </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="apps-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:apps"></ha-icon>
          </button>
          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:checkbox-blank-circle-outline"></ha-icon>
          </button>

          ${drawAppLaunchButtons(this, this._config, 3, appButtonMax["XM2"])}

          <div> </div>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>
          <div> </div>

          <div> </div>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>
          <div> </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${renderMiLogo()}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Chromecast 1, 2, or 3
    if ( ['CC1', 'CC2', 'CC3'].includes(getDeviceAttribute('defaultRemoteStyle'))) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="chromecast-remote-body ${getDeviceAttribute('defaultRemoteStyle')}">
          ${drawDeviceName(this, this._config, 'top')}

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}> </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:arrow-left"></ha-icon>
          </button>
          <button class="remote-button keyboard-button" id="keyboard-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:keyboard-outline"></ha-icon>
          </button>


          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:home"></ha-icon>
          </button>
          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-mute"></ha-icon>
          </button>

          ${drawMediaControlButtons(this, this._config)}


          ${drawAppLaunchButtons(this, this._config, 2, appButtonMax[getDeviceAttribute('defaultRemoteStyle')])}

          <div class="chromecastBottomIndentedRow">
            <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:power"></ha-icon>
            </button>
            <div class="notch"> </div>
            <button class="remote-button" id="input-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:import"></ha-icon>
            </button>
          </div>

          <div class="chromecastVolumeRocker">
            <button class="remote-button" id="volume-down-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:volume-minus"></ha-icon>
            </button>
            <button class="remote-button" id="volume-up-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:volume-plus"></ha-icon>
            </button>
          </div>

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Apple TV Remote - Style 1
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AR1' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="apple-remote-body AR1">
          ${drawDeviceName(this, this._config, 'top')}

          <div class="dpadContainer AR1Dpad">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}></button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>


          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            MENU
          </button>
          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>

          ${drawAppLaunchButtons(this, this._config, 2, appButtonMax["AR1"])}

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render Apple TV Remote - Style 2
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AR2' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="apple-remote-body AR2">
        <div class="AR2TopSection">
          ${drawDeviceName(this, this._config, 'top')}

          <div class="two-col-span apple-tv-top">
            <div></div>
            <div class="notch"></div>
            <div></div>
          </div>

          <div class="dpadContainer">
            <button class="centerbutton" id="center-button" @pointerdown=${this.buttonDown}>
              <ha-icon icon="mdi:checkbox-blank-circle"></ha-icon>
            </button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:arrow-top-left"></ha-icon>
              </button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:arrow-top-right"></ha-icon>
              </button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:arrow-bottom-left"></ha-icon>
              </button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:arrow-bottom-right"></ha-icon>
              </button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            MENU
          </button>
          <button class="remote-button" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:monitor"></ha-icon>
          </button>

        </div>
        <div class="AR2BottomSection">

          <button class="remote-button" id="search-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:magnify"></ha-icon>
          </button>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>


          <button class="remote-button" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>

          ${drawAppLaunchButtons(this, this._config, 2, appButtonMax["AR2"])}

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
        </div>

      </div>

      </ha-card>
    `;
    }


    // Render Apple TV Remote - Style 3
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AR3' ) {
    return html`
      <ha-card>

      ${cssVars}

      <div class="apple-remote-body AR3">
          ${drawDeviceName(this, this._config, 'top')}

          <div class="two-col-span apple-tv-top">
            <div></div>
            <div class="notch"></div>
            <div class="right">
              <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
                <ha-icon icon="mdi:power"></ha-icon>
              </button>
            </div>
          </div>

          <div class="dpadContainer">
            <button class="centerbutton type-button" id="center-button" @pointerdown=${this.buttonDown}></button>
            <div class="directionButtonContainer">
              <button class="dpadbutton" id="up-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="right-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="left-button" @pointerdown=${this.buttonDown}></button>
              <button class="dpadbutton" id="down-button" @pointerdown=${this.buttonDown}></button>
            </div>
          </div>

          <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:chevron-left"></ha-icon>
          </button>
          <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:monitor"></ha-icon>
          </button>


          <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:play-pause"></ha-icon>
          </button>
          <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
            +
          </button>


          <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
            <ha-icon icon="mdi:volume-off"></ha-icon>
          </button>
          <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
            &#x2013;
          </button>

          ${drawAppLaunchButtons(this, this._config, 2, appButtonMax["AR3"])}

          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}

      </div>

      </ha-card>
    `;
    }


    // Render App Launcher 1
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AL1' ) {
    return html`
      <ha-card>
        ${cssVars}
        <div class="remote-body AL1">
          ${drawDeviceName(this, this._config, 'top')}
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["AL1"])}
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
        </div>
      </ha-card>
    `;
    }


    // Render App Launcher 2
    if ( getDeviceAttribute('defaultRemoteStyle') == 'AL2' ) {
      var lpb4icon = 'mdi:rewind';
      var lpb6icon = 'mdi:fast-forward';
      var rpb2icon = 'mdi:restart';
      var rpb2id = 'reboot-button';
      var hiddenclass = '';
      if(this._config.device_family == 'apple-tv') {
        var lpb4icon = 'mdi:skip-backward';
        var lpb6icon = 'mdi:skip-forward';
        var rpb2icon = 'mdi:magnify';
        var rpb2id = 'search-button';
        var hiddenclass = 'hidden';
      }

      // conditionally hide the app launcher section if no apps are selected
      const hasApps = Object.entries(this._config).some(([key, value]) => /^app_launch_\d+$/.test(key) && value);
      const noAppsClass = hasApps ? '' : 'noApps';

      // conditionally hide the button frame sections and their backgrounds
      var rowClass = "row";
      if(this._config.hide_button_group_frame == true) {
        rowClass="row noframes";
      }

      // allow the dpad style to change for AL2 remotes
      function getDpad(caller, style='amazon-fire') {
        var dpadClass = '';
        switch(style) {
          case 'apple-tv-black':
            dpadClass = 'AR3 ';
            break;
          case 'apple-tv-silver':
            dpadClass = 'AR1 ';
            break;
          case 'chromecast':
            dpadClass = 'CC ';
            break;
          case 'xiaomi':
            dpadClass = 'XM ';
            break;
          case 'minimal':
            dpadClass = "minimal ";
            break;
        }
        if(style=='minimal'){
          return html`

              <div class="${dpadClass}dpadContainer">
                  <div> </div>
                  <button class="dpadbutton" id="up-button" @pointerdown=${caller.buttonDown}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="57" height="19" viewBox="0 0 57 19" stroke="#b3b3b3" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path fill="none" d="M3 15Q23 3 28 3q5 0 25 12" stroke-width="6"/></svg>
                  </button>
                  <div> </div>
                  <button class="dpadbutton" id="left-button" @pointerdown=${caller.buttonDown}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="19" height="57" viewBox="0 0 19 57" stroke="#b3b3b3" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path fill="none" d="M15 53Q3 33 3 28q0-5 12-25" stroke-width="6"/></svg>
                  </button>
                  <button class="centerbutton" id="center-button" @pointerdown=${caller.buttonDown}> </button>
                  <button class="dpadbutton" id="right-button" @pointerdown=${caller.buttonDown}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="19" height="57" viewBox="0 0 19 57" stroke="#b3b3b3" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path fill="none" d="M3 3q12 20 12 25 0 5-12 25" stroke-width="6"/></svg>
                  </button>
                  <div> </div>
                  <button class="dpadbutton" id="down-button" @pointerdown=${caller.buttonDown}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="57" height="19" viewBox="0 0 57 19" stroke="#b3b3b3" stroke-linecap="round" stroke-linejoin="round" fill="#fff" fill-rule="evenodd"><path fill="none" d="M53 3Q33 15 28 15 23 15 3 3" stroke-width="6"/></svg>
                  </button>
                  <div> </div>
              </div>

          `;
        }
        else {
          return html`
              <div class="${dpadClass}dpadContainer">
                <button class="centerbutton" id="center-button" @pointerdown=${caller.buttonDown}> </button>
                <div class="directionButtonContainer">
                  <button class="dpadbutton" id="up-button" @pointerdown=${caller.buttonDown}></button>
                  <button class="dpadbutton" id="right-button" @pointerdown=${caller.buttonDown}></button>
                  <button class="dpadbutton" id="left-button" @pointerdown=${caller.buttonDown}></button>
                  <button class="dpadbutton" id="down-button" @pointerdown=${caller.buttonDown}></button>
                </div>
              </div>
          `;
        }
      }

      return html`
      <ha-card>
        ${cssVars}
        <div class="remote-body AL2">
          ${drawDeviceName(this, this._config, 'top')}
          ${drawAppLaunchButtons(this, this._config, 'fill', appButtonMax["AL2"])}

          <div class="ALControlsContainer ${noAppsClass}">

            <div class="left-pocket-controls">
              <div class="${rowClass}">
                <button class="remote-button${powerStatusClass}" id="power-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="mdi:power"></ha-icon>
                </button>
                <button class="remote-button" id="back-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="mdi:arrow-left"></ha-icon>
                </button>
                <button class="remote-button${homeStatusClass}" id="home-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="mdi:home-outline"></ha-icon>
                </button>
              </div>
              <div class="${rowClass}">
                <button class="remote-button" id="rewind-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="${lpb4icon}"></ha-icon>
                </button>
                <button class="remote-button${playingStatusClass}" id="playpause-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="mdi:play-pause"></ha-icon>
                </button>
                <button class="remote-button" id="fastforward-button" @pointerdown=${this.buttonDown}>
                  <ha-icon icon="${lpb6icon}"></ha-icon>
                </button>
              </div>
            </div>

            <div class="center-pocket-controls">
              ${getDpad(this, this._config.dpad_style)}
            </div>

            <div class="right-pocket-controls">
              <div class="${rowClass}">
                <div class="volumeContainer">
                  <button class="remote-button round-top" id="volume-up-button" @pointerdown=${this.buttonDown}>
                    +
                  </button>
                  <button class="remote-button round-bottom" id="volume-down-button" @pointerdown=${this.buttonDown}>
                    &#x2013;
                  </button>
                </div>
                <div>
                  <button class="remote-button" id="${rpb2id}" @pointerdown=${this.buttonDown}>
                    <ha-icon icon="${rpb2icon}"></ha-icon>
                  </button>
                  <br>
                  <button class="remote-button" id="mute-button" @pointerdown=${this.buttonDown}>
                    <ha-icon icon="mdi:volume-mute"></ha-icon>
                  </button>
                </div>
                <div>
                  <button class="remote-button keyboard-button ${hiddenclass}" id="keyboard-button" @pointerdown=${this.buttonDown}>
                    <ha-icon icon="mdi:keyboard-outline"></ha-icon>
                  </button>
                  <br>
                  <button class="remote-button ${hiddenclass}" id="hamburger-button" @pointerdown=${this.buttonDown}>
                    <ha-icon icon="mdi:menu"></ha-icon>
                  </button>
                </div>
              </div>
            </div>
          </div>
          ${drawDeviceName(this, this._config, 'bottom')}
          ${drawVibemoteVersionNumber(this, this._config)}
        </div>
      </ha-card>
    `;
    }


  }



  static _directionButtons = {
    'up-button': ['up', 103], 'left-button': ['left', 105],
    'right-button': ['right', 106], 'down-button': ['down', 108],
  };

  _cancelButtonInteraction() {
    this._buttonInteraction?.cancel();
  }

  _beginButtonInteraction(target, event) {
    this._cancelButtonInteraction();
    const owner = target.ownerDocument;
    const view = owner.defaultView;
    const listeners = [];
    const intervals = new Set();
    const releases = new Set();
    let resolveAction;
    let held = false;
    let holdTimer;
    const interaction = {
      active: true,
      action: new Promise(resolve => { resolveAction = resolve; }),
      cancel: () => finish(null),
      repeat: (callback, delay) => {
        if (interaction.active) intervals.add(setInterval(callback, delay));
      },
      onRelease: callback => {
        if (interaction.active) releases.add(callback);
      },
    };
    const listen = (node, type, handler) => {
      node.addEventListener(type, handler, true);
      listeners.push(() => node.removeEventListener(type, handler, true));
    };
    const matchesPointer = released => event.pointerId === undefined ||
      released.pointerId === undefined || released.pointerId === event.pointerId;
    const finish = action => {
      if (!interaction.active) return;
      interaction.active = false;
      clearTimeout(holdTimer);
      for (const interval of intervals) clearInterval(interval);
      for (const unlisten of listeners) unlisten();
      if (this._buttonInteraction === interaction) this._buttonInteraction = undefined;
      resolveAction(held ? null : action);
      // Each raw key-down has exactly one matching key-up, even on cancellation.
      for (const release of releases) release();
      intervals.clear();
      releases.clear();
    };
    const release = released => {
      if (matchesPointer(released)) finish('click');
    };
    const cancel = cancelled => {
      if (matchesPointer(cancelled)) finish(null);
    };
    listen(owner, 'pointerup', release);
    listen(owner, 'mouseup', release);
    listen(owner, 'pointercancel', cancel);
    listen(target, 'lostpointercapture', cancel);
    listen(view, 'blur', interaction.cancel);
    listen(owner, 'visibilitychange', () => { if (owner.hidden) interaction.cancel(); });
    listen(target, 'touchmove', interaction.cancel);
    listen(target, 'mouseout', departed => {
      if (!target.contains(departed.relatedTarget)) interaction.cancel();
    });
    holdTimer = setTimeout(() => {
      if (!interaction.active) return;
      held = true;
      resolveAction('hold');
    }, 500);
    this._buttonInteraction = interaction;
    return interaction;
  }

  // Vibemote Button Click or Click + Hold Handler
  buttonDown(clicked) {

    // Ignore right clicks
    if (clicked.which === 3 || clicked.button > 0 || (clicked.type === 'pointerdown' && clicked.isPrimary === false)) {
      return;
    }

    // Inspect user prefs & setup click timer
    const _config = this._config;
    const _hass = this.hass;
    const deviceType = this._config.device_type;
    const deviceFamily = this._config.device_family;
    const entity = this._config.entity;
    const compatibility_mode = this._config.compatibility_mode || 'default';
    const overrides = this._config.button_overrides;
    const atvRemoteEntity = this._config.android_tv_remote_entity;
    const rokuRemoteEntity = this._config.roku_remote_entity;
    const activityLight = this.renderRoot.querySelector('.activityLight');
    const pressedTarget = clicked.currentTarget || clicked.target;
    const buttonID = pressedTarget?.id;
    if (!buttonID) return;
    this._cancelButtonInteraction();

    // Reuse the catalog for this configuration, including inputs and custom launchers
    const appmap = getAppMap(this._config, true);


    // Function for buttons that need overrides because HA integration support is lacking
    function unsupportedButton(){
      alert('"'+buttonID+"\"\n\nUse a button override to program this button\nhttps://github.com/LukaHummel/HA-Vibemote#button-overrides");
      return;
    }

    const hasATVAssociation = Boolean(atvRemoteEntity) && deviceFamily !== 'amazon-fire';
    const eventListenerBinPath = ['default', 'strong'].includes(compatibility_mode)
      ? deviceAttributeQuery('defaultEventListenerBinPath', _config)
      : '/dev/input/' + compatibility_mode;

    // Function to handle translations from English to the user's language
    const ha_language = this.hass.config.language;
    function translateToUsrLang(englishString) {
        var translatedString = englishString;
        if (typeof translationmap.get(ha_language) !== 'undefined'){
            if (typeof translationmap.get(ha_language)[englishString] !== 'undefined'){
                translatedString = translationmap.get(ha_language)[englishString];
            }
        }
        return translatedString;
    }

    // Keep service arguments separate from the configuration owned by Home Assistant.
    function getCustomServiceArgs(def) {
      const service = def.action ?? def.service;
      if (typeof service !== 'string' || !def.target || typeof def.target !== 'object') return;
      const [domain, action, extra] = service.split('.');
      if (!domain || !action || extra !== undefined) return;
      return [domain, action, { ...def.target, ...def.data }];
    }

    // Check for and handle button overrides before proceeding
    // No HOLD actions for button overrides are supported
    if(typeof overrides !== 'undefined' && overrides !== null) {
        if(typeof overrides[buttonID] !== 'undefined') {
            const overrideDef = overrides[buttonID];
            if(overrideDef !== null) {
              if(typeof overrideDef.script !== 'undefined') {
                // handle overrides via external script
                try{ _hass.callService("script", overrideDef.script, overrideDef.data) }
                catch { return; }
                fireEvent(this, 'haptic', 'light'); // haptic feedback on success
                return;
              }
              else if((typeof overrideDef.service !== 'undefined' || typeof overrideDef.action !== 'undefined') && typeof overrideDef.target !== 'undefined') {
                // handle overrides via yaml instructions
                var ServiceDetails = getCustomServiceArgs(overrideDef);
                if (!ServiceDetails) return;
                try{ _hass.callService(...ServiceDetails) }
                catch { return; }
                fireEvent(this, 'haptic', 'light'); // haptic feedback on success
                return;
              }
            }
        }
    }


    // Handle custom launcher button clicks
    // No HOLD actions for custom launchers are supported
    if (buttonID.startsWith('customlauncher ')) {
      const customLauncherKey = buttonID.replace(/-button$/, '');
      const configured = _config.custom_launchers;
      const launchers = Array.isArray(configured) ? configured : [configured];
      const launcher = launchers.find((definition, index) => definition &&
        customLauncherKey === 'customlauncher ' + (definition.friendly_name || definition.label || 'customlauncher ' + (index + 1)));
      if (!launcher) return;
      const details = launcher.script
        ? ['script', launcher.script, launcher.data]
        : getCustomServiceArgs(launcher);
      if (!details) return;
      try { _hass.callService(...details); }
      catch { return; }
      fireEvent(this, 'haptic', 'light');
      return;
    }


    // Handle Built-in App launcher buttons (existing in JSON map)
    // No HOLD actions for app launchers are supported
    const appkey = buttonID.substr(0, buttonID.indexOf("-button"));
    if(appmap.has(appkey)) {
      var familySpecificAppData = appmap.get(appkey)[deviceFamily];
      if(familySpecificAppData && (familySpecificAppData.adbLaunchCommand || familySpecificAppData.appName || familySpecificAppData.remoteCommand)) {
        var adbcommand = familySpecificAppData.adbLaunchCommand;
        var sourceName = familySpecificAppData.appName;
        var remoteCommand = familySpecificAppData.remoteCommand;
      }
      else {
        var adbcommand = appmap.get(appkey).adbLaunchCommand;
        var sourceName = appmap.get(appkey).appName;
        var remoteCommand = appmap.get(appkey).remoteCommand
      }
      sourceName = translateToUsrLang(sourceName);
      fireEvent(this, 'haptic', 'light');
      if (typeof remoteCommand != 'undefined' && ['apple-tv', 'roku'].includes(deviceFamily)) {
        var data = JSON.parse(remoteCommand);
        switch (deviceFamily) {
          case 'apple-tv':
            data['entity_id'] = _config.apple_tv_remote_entity;
            break;
          case 'roku':
            data['entity_id'] = rokuRemoteEntity;
            break;
        }
        _hass.callService("remote", "send_command", data);
        return;
      }
      if (typeof adbcommand == 'undefined') {
        _hass.callService("media_player", "select_source", { entity_id: _config.entity, source: sourceName});
        return;
      }
      else {
        if(adbcommand == 'adb shell reboot') {
          if(confirm('Are you sure you want to reboot '+(_hass.states[entity]?.attributes.friendly_name || entity)) == false) {
            return;
          }
        }
        _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: adbcommand });
        return;
      }
      return;
    }


    // Catch-all for none/other configurations where a button hasn't been defined in YAML config
    if(_config.entity === 'none') {
        unsupportedButton();
        return;
    }


    // detect difference between click or hold actions
    // then carry out the appropriate actions
    const interaction = this._beginButtonInteraction(pressedTarget, clicked);
    return getActionType(this);
    async function getActionType(that) {
      // After determining the button interaction type,
      // send the appropriate commands
      const actionType = await interaction.action;
      if (actionType === null || that._config !== _config || !that.isConnected ||
          (actionType === 'hold' && !interaction.active)) return;
      if(actionType == 'click' || actionType == 'hold') {

        // Flash activity light if it exists
        if (activityLight) {
          activityLight.style.opacity = '1';
          setTimeout(function() {activityLight.style.opacity = '0'}, 100);
        }

        // provide haptic feedback for button press
        fireEvent(that, 'haptic', 'light')



        // Power Button Click
        if(buttonID == 'power-button' && actionType == 'click') {
          const state = _hass.states[entity];
          const stateStr = state ? state.state : 'off';
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            if(stateStr != 'off' && stateStr != 'unavailable' && stateStr != 'standby') {
              _hass.callService("media_player", "turn_off", { entity_id: entity});
            }
            else {
              _hass.callService("media_player", "turn_on", { entity_id: entity});
            }
              return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_POWER' });
          }
          else if (compatibility_mode == 'strong' && eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'POWER' });
          }
          else if(compatibility_mode == 'strong') {
            _hass.callService("media_player", "toggle", { entity_id: entity});
          }
          else if(deviceType == 'fire_stick_4k'   || deviceType == 'fire_tv_stick_4k_max' ||
                  deviceType == 'fire_tv_3rd_gen' || deviceType =='fire_stick_second_gen' ||
                  deviceType == 'fire_tv_stick_4k_second_gen' ) {
            if(stateStr != 'off' && stateStr != 'unavailable') {
              _hass.callService("media_player", "turn_off", { entity_id: entity});
            }
            else {
              _hass.callService("media_player", "turn_on", { entity_id: entity});
            }
          }
          else if (deviceType == 'fire_tv_cube_third_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 116 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 116 0 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent /dev/input/event2 1 9 1 && sendevent /dev/input/event2 0 0 0 && sendevent /dev/input/event2 1 9 0 && sendevent /dev/input/event2 0 0 0' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'POWER' });
          }
          return;
        }
        // Power Button Hold
        if(buttonID == 'power-button' && actionType == 'hold') {
          if(['amazon-fire', 'apple-tv', 'chromecast', 'nvidia-shield', 'onn', 'roku'].includes(deviceFamily)) {
            return;
          }
          if(deviceFamily == 'xiaomi'){
            if(hasATVAssociation) {
              _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_POWER', num_repeats: 1, delay_secs: 0, hold_secs: 0.75 });
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent --longpress POWER'});
            }
            return;
          }
        }



        // Account Button (Google TV) Click
        if(buttonID == 'profile-button' && actionType == 'click') {
          _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent KEYCODE_PROFILE_SWITCH' });
          return;
        };
        // Account Button (Google TV) Hold
        if(buttonID == 'profile-button' && actionType == 'hold') {
          // no special behaviors found for this yet
          return;
        }



        // Magic Button / Star Button (Google TV / onn pro) Click
        if(buttonID == 'magic-star-button' && actionType == 'click') {
          if (deviceType == 'onn-streaming-device-4k-pro') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent 313' });
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        };
        // Magic Button / Star Button (Google TV / onn pro) Hold
        if(buttonID == 'magic-star-button' && actionType == 'hold') {
          if (deviceType == 'onn-streaming-device-4k-pro') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent --longpress 313' });
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        };



        // Keyboard button click
        if(buttonID == 'keyboard-button' && actionType == 'click') {
          if(['apple-tv'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          var text = prompt("Enter text to send");
          if (text && text != '') {
            if(['roku'].includes(deviceFamily)) {
              _hass.callService("remote", "send_command", { entity_id: rokuRemoteEntity, command: 'Lit_'+text, num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }
            else {
              var escapedText = text.replace(/"/g, "\\\"");
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'input text "'+escapedText+'"' });
            }
          }
          return;
        };
        // Keyboard button hold
        if(buttonID == 'keyboard-button' && actionType == 'hold') {
          // no special behaviors dreamed up for this yet
          return;
        }



        // Directional controls share transport selection, timings, and release cleanup.
        const direction = VibemoteCard._directionButtons[buttonID];
        if (direction) {
          const [name, keycode] = direction;
          if (['apple-tv', 'roku'].includes(deviceFamily)) {
            const appleTV = deviceFamily === 'apple-tv';
            const data = {
              entity_id: appleTV ? _config.apple_tv_remote_entity : rokuRemoteEntity,
              command: name, num_repeats: 1, delay_secs: 0,
              hold_secs: actionType === 'hold' && appleTV ? 1 : 0,
            };
            const send = () => _hass.callService('remote', 'send_command', data);
            send();
            if (actionType === 'hold') interaction.repeat(send, appleTV ? 1025 : 250);
          } else if (hasATVAssociation) {
            const data = { entity_id: atvRemoteEntity, command: 'KEYCODE_DPAD_' + name.toUpperCase() };
            if (actionType === 'hold') Object.assign(data, { num_repeats: 1, delay_secs: 0, hold_secs: 0.5 });
            const send = () => _hass.callService('remote', 'send_command', data);
            send();
            if (actionType === 'hold') interaction.repeat(send, 525);
          } else if (compatibility_mode === 'strong' || eventListenerBinPath === 'undefined') {
            const send = () => _hass.callService('androidtv', 'adb_command', { entity_id: entity, command: name.toUpperCase() });
            send();
            if (actionType === 'hold') interaction.repeat(send, 250);
          } else {
            const press = 'sendevent ' + eventListenerBinPath + ' 1 ' + keycode + ' 1 && sendevent ' + eventListenerBinPath + ' 0 0 0';
            const release = 'sendevent ' + eventListenerBinPath + ' 1 ' + keycode + ' 0 && sendevent ' + eventListenerBinPath + ' 0 0 0';
            _hass.callService('androidtv', 'adb_command', { entity_id: entity, command: actionType === 'click' ? press + ' && ' + release : press });
            if (actionType === 'hold') interaction.onRelease(() => {
              _hass.callService('androidtv', 'adb_command', { entity_id: entity, command: release + ' ' });
            });
          }
          return;
        }


        // Center Button Click
        if(buttonID == 'center-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            var t = deviceFamily+"_remote_entity";
            var confname = t.replace(/\-/, "_");
            _hass.callService("remote", "send_command", { entity_id: _config[confname], command: 'select', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_DPAD_CENTER' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'CENTER' });
          }
          else {
            if(deviceType == 'fire_tv_4_series' || deviceType == 'fire_tv_toshiba_v35' || deviceType == 'fire_tv_jvc-4k-2021') {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 28 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 28 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
            else if(deviceType == 'mi-box-s') {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 353 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 353 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 96 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 96 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
          }
          return;
        }
        // Center Button Hold
        if(buttonID == 'center-button' && actionType == 'hold') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            var t = deviceFamily+"_remote_entity";
            var confname = t.replace(/\-/, "_");
            // This strategy does not work with Roku - https://github.com/home-assistant/core/issues/123999
            _hass.callService("remote", "send_command", { entity_id: _config[confname], command: 'select', num_repeats: 1, delay_secs: 0, hold_secs: 1});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_DPAD_CENTER', num_repeats: 1, delay_secs: 0, hold_secs: 0.75 });
            return;
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            // This adb shell input keyevent --longpress 23 strategy does not seem to work with the NVIDIA Shield, onn. or Chromecast through ADB
            // need to rapidfire the center button like we do the other dpad buttons
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent 23' });
            interaction.repeat(() => {
                    _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'adb shell input keyevent 23' });
            }, 250);
          }
          else {
            if(deviceType == 'fire_tv_4_series' || deviceType == 'fire_tv_toshiba_v35' || deviceType == 'fire_tv_jvc-4k-2021') {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 28 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 28 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            else if(deviceType == 'mi-box-s') {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 353 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 353 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 96 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 96 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
          }
          return;
        }



        // Replay Button Click
        if(buttonID == 'replay-button' && actionType == 'click') {
          if(['roku'].includes(deviceFamily)) {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'replay', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        }
        // Replay Button Hold
        if(buttonID == 'replay-button' && actionType == 'hold') {
          if(['roku'].includes(deviceFamily)) {
            // hold does not work with Roku - https://github.com/home-assistant/core/issues/123999 - using a 1/4 sec repeat is an ok substitute for now
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'replay', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            interaction.repeat(() => {
                    _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'replay', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          return;
        }



        // Options Button Click
        if(buttonID == 'options-button' && actionType == 'click') {
          if(['roku'].includes(deviceFamily)) {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'info', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
        }
        // Options Button Hold
        if(buttonID == 'options-button' && actionType == 'hold') {
          // no special behaviors found for this yet
          return;
        }



        // Apps Button Click
        if(buttonID == 'apps-button' && actionType == 'click') {
          if (deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start -n com.google.android.tvlauncher/.appsview.AppsViewActivity' });
          }
          else if (deviceFamily == 'nvidia-shield') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_APP_SWITCH' });
          }
          else if (deviceFamily == 'amazon-fire') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'am start -n com.amazon.venezia/com.amazon.venezia.grid.AppsGridLauncherActivity' });
          }
          else if (deviceFamily == 'onn') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_ALL_APPS' });
          }
          else if (deviceFamily == 'roku') {
            unsupportedButton();
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'RECENTS' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 757 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 757 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Apps Button Hold
        if(buttonID == 'apps-button' && actionType == 'hold') {
          // no special behaviors found for this yet
          return;
        }



        // Back Button Click
        if(buttonID == 'back-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'menu', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'back', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_BACK' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'BACK' });
          }
          return;
        }
        // Back Button Hold
        if(buttonID == 'back-button' && actionType == 'hold') {
          // no special behaviors found for this with Chromecast, FireTV, onn., NVIDIA Shield, Roku, or Xiaomi mi
          if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'home', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          return;
        }



        // Home Button Click
        if(buttonID == 'home-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'top_menu', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'home', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_HOME' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'HOME' });
          }
          return;
        }
        // Home Button Hold
        if(buttonID == 'home-button' && actionType == 'hold') {
          // no special behavior noticed for Roku
          if(deviceFamily == 'amazon-fire') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent SETTINGS' });
          }
          else if(['chromecast', 'onn'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 83' });
          }
          else if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'home', num_repeats: 1, delay_secs: 0, hold_secs: 1});
          }
          else if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_HOME', num_repeats: 1, delay_secs: 0, hold_secs: 0.75});
          }
          else if(['nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_ALL_APPS' });
          }
          return;
        }



        // Hamburger Button Click
        if(buttonID == 'hamburger-button' && actionType == 'click') {
          if(['apple-tv', 'roku', 'onn'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if(deviceType == 'shield-tv-pro-2019' || deviceType == 'shield-tv-2019') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'am start -a android.settings.SETTINGS' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'MENU' });
          }
          else if(['xiaomi'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start -n com.android.tv.settings/com.android.tv.settings.MainSettings' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 139 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 139 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Hamburger Button Hold
        if(buttonID == 'hamburger-button' && actionType == 'hold') {
          // no special behaviors found for this with FireTV, or NVIDIA Shield
          // the hamburger button for Xiaomi isn't actually real
          return;
        }



        // Rewind Button Click
        if(buttonID == 'rewind-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'skip_backward', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'reverse', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_MEDIA_REWIND' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined' || deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'REWIND' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 168 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 168 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Rewind Button Hold
        if(buttonID == 'rewind-button' && actionType == 'hold') {
          if(['apple-tv'].includes(deviceFamily)) {
            // n/a for Apple TV (assuming rewind translates to skip_backward)
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            // hold does not work with Roku - https://github.com/home-assistant/core/issues/123999 - using a 0.15 sec repeat is an ok-ish substitute for now
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'reverse', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            interaction.repeat(() => {
                    _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'reverse', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 150);
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_MEDIA_REWIND', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            interaction.repeat(() => {
                    _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_MEDIA_REWIND', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 100);
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'REWIND' });
            interaction.repeat(() => {
                    _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'REWIND' });
            }, 250);
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 168 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
            interaction.onRelease(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 168 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
            });
          }
          return;
        }



        // Play/Pause Button Click
        if(buttonID == 'playpause-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            var playpausecommand = 'pause';
            if(_hass.states[entity]?.state=='paused'){ playpausecommand = 'play'; };
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: playpausecommand, num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'play', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_MEDIA_PLAY_PAUSE' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined' || deviceType == 'mi-box-s') {
            _hass.callService("media_player", "media_play_pause", { entity_id: _config.entity});
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 164 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 164 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Play/Pause Button Hold
        if(buttonID == 'playpause-button' && actionType == 'hold') {
          // Button does not exist for apple tv, chromecast, onn., or xiaomi - so no hold behaviors are emulated
          // No special behaviors noticed for this with FireTV, NVIDIA Shield, or Roku
          return;
        }



        // Fast Forward Button Click
        if(buttonID == 'fastforward-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'skip_forward', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'forward', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_MEDIA_FAST_FORWARD' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined' || deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'FAST_FORWARD' });
          }
          else {
            if(deviceType == 'fire_tv_4_series' || deviceType == 'fire_tv_toshiba_v35' || deviceType == 'fire_tv_jvc-4k-2021') {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 159 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 159 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 208 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 208 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
          }
          return;
        }
        // Fast Forward Button Hold
        if(buttonID == 'fastforward-button' && actionType == 'hold') {
          if(['apple-tv'].includes(deviceFamily)) {
            // n/a for Apple TV (assuming fast forward translates to skip_forward)
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            // hold does not work with Roku - https://github.com/home-assistant/core/issues/123999 - using a 0.15 sec repeat is an ok-ish substitute for now
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'forward', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            interaction.repeat(() => {
                    _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'forward', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 150);
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_MEDIA_FAST_FORWARD', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            interaction.repeat(() => {
                    _hass.callService("remote", "send_command", { entity_id: atvRemoteEntity, command: 'KEYCODE_MEDIA_FAST_FORWARD', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 100);
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'FAST_FORWARD' });
            interaction.repeat(() => {
                    _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'FAST_FORWARD' });
            }, 250);
          }
          else {
            if(deviceType == 'fire_tv_4_series' || deviceType == 'fire_tv_toshiba_v35' || deviceType == 'fire_tv_jvc-4k-2021') {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 159 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 159 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 208 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 208 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            return;
          }
        }



        // Send Google TV volume key events through the configured ADB media player,
        // even when navigation uses an associated Android TV Remote entity. Restore
        // CEC volume forwarding if disabled, including after a reboot or settings change.
        const googleTVVolumeKey = {
          'volume-up-button': 'KEYCODE_VOLUME_UP',
          'volume-down-button': 'KEYCODE_VOLUME_DOWN',
          'mute-button': 'KEYCODE_VOLUME_MUTE',
        }[buttonID];
        if (deviceFamily === 'chromecast' && googleTVVolumeKey) {
          // Check before setting to avoid reconfiguring HDMI audio on every repeat.
          // Older firmware may lack this setting; still send the key event if so.
          const ensureCECVolume = 'if [ "$(cmd hdmi_control cec_setting get volume_control_enabled 2>/dev/null)" = "volume_control_enabled = 0" ]; then cmd hdmi_control cec_setting set volume_control_enabled 1 >/dev/null 2>&1; fi; ';
          const send = () => _hass.callService('androidtv', 'adb_command', {
            entity_id: entity, command: ensureCECVolume + 'input keyevent ' + googleTVVolumeKey,
          });
          if (actionType === 'click') send();
          else if (actionType === 'hold' && buttonID !== 'mute-button') interaction.repeat(send, 250);
          return;
        }

        // Volume Up Button Click
        if(buttonID == 'volume-up-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            var t = deviceFamily+"_remote_entity";
            var confname = t.replace(/\-/, "_");
            _hass.callService("remote", "send_command", { entity_id: _config[confname], command: 'volume_up', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_VOLUME_UP' });
          }
          else if(deviceFamily == 'nvidia-shield') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell cmd media_session volume --show --adj raise' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'VOLUME_UP' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 115 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 115 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Volume Up Button Hold
        if(buttonID == 'volume-up-button' && actionType == 'hold') {
          if(['apple-tv'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'volume_up', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'volume_up', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          if(hasATVAssociation) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_VOLUME_UP' });
            }, 250);
            return;
          }
          else if(deviceFamily == 'nvidia-shield') {
            interaction.repeat(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell cmd media_session volume --show --adj raise' });
            }, 250);
            return;
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            interaction.repeat(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'VOLUME_UP' });
            }, 250);
            return;
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 115 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
            interaction.onRelease(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 115 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
            });
          }
          return;
        }



        // Volume Down Button Click
        if(buttonID == 'volume-down-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            var t = deviceFamily+"_remote_entity";
            var confname = t.replace(/\-/, "_");
            _hass.callService("remote", "send_command", { entity_id: _config[confname], command: 'volume_down', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_VOLUME_DOWN' });
          }
          else if(deviceFamily == 'nvidia-shield') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell cmd media_session volume --show --adj lower' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'VOLUME_DOWN' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 114 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 114 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Volume Down Button Hold
        if(buttonID == 'volume-down-button' && actionType == 'hold') {
          if(['apple-tv'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.apple_tv_remote_entity, command: 'volume_down', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'volume_down', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          if(hasATVAssociation) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_VOLUME_DOWN' });
            }, 250);
            return;
          }
          else if(deviceFamily == 'nvidia-shield') {
            interaction.repeat(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell cmd media_session volume --show --adj lower' });
            }, 250);
            return;
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            interaction.repeat(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'VOLUME_DOWN' });
            }, 250);
            return;
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 114 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
            interaction.onRelease(() => {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 114 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
            });
          }
          return;
        }



        // Mute Button Click
        if(buttonID == 'mute-button' && actionType == 'click') {
          if(deviceFamily == 'apple-tv') {
            unsupportedButton();
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'volume_mute', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if(hasATVAssociation) {
            _hass.callService("remote", "send_command", { entity_id: _config.android_tv_remote_entity, command: 'KEYCODE_VOLUME_MUTE' });
          }
          else if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'MUTE' });
          }
          else if (deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 164'});
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 113 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 113 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Mute Button Hold
        if(buttonID == 'mute-button' && actionType == 'hold') {
          // Button does not exist for chromecast, NVIDIA Shield, or xiaomi - so no hold behaviors are emulated
          // No special behaviors noticed for this with Apple TV, FireTV, onn., or Roku
          return;
        }



        // Channel Up Button Click
        if(buttonID == 'channel-up-button' && actionType == 'click') {
          if(['apple-tv', 'chromecast', 'nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'channel_up', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if (['homatics'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_UP'});
            return;
          }
          if (['fire_tv_stick_4k_second_gen', 'fire_tv_stick_4k_max_second_gen', 'onn-streaming-device-4k-pro', 'onn-4k-streaming-box', 'onn-full-hd-streaming-stick'].includes(deviceType)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_UP'});
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 402 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 402 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Channel Up Button Hold
        if(buttonID == 'channel-up-button' && actionType == 'hold') {
          // No special behaviors noticed for this with onn.
          // Button does not exist for Apple TV, Chromecast, Homatics, NVIDIA Shield, or Xiaomi - so no hold behaviors are emulated
          if(['onn', 'apple-tv', 'chromecast', 'homatics', 'nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'channel_up', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          else {
            if (['fire_tv_stick_4k_second_gen', 'fire_tv_stick_4k_max_second_gen'].includes(deviceType)) {
              interaction.repeat(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_UP'});
              }, 250);
              return;
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 402 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 402 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            return;
          }
        }



        // Channel Down Button Click
        if(buttonID == 'channel-down-button' && actionType == 'click') {
          if(['apple-tv', 'chromecast', 'nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'channel_down', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          if (['homatics'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_DOWN'});
            return;
          }
          if (['fire_tv_stick_4k_second_gen', 'fire_tv_stick_4k_max_second_gen', 'onn-streaming-device-4k-pro', 'onn-4k-streaming-box', 'onn-full-hd-streaming-stick'].includes(deviceType)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_DOWN'});
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 403 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 403 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Channel Down Button Hold
        if(buttonID == 'channel-down-button' && actionType == 'hold') {
          // No special behaviors noticed for this with onn.
          // Button does not exist for Apple TV, Chromecast, NVIDIA Shield, or Xiaomi - so no hold behaviors are emulated
          if(['onn', 'apple-tv', 'chromecast', 'homatics', 'nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
            return;
          }
          if(['roku'].includes(deviceFamily)) {
            interaction.repeat(() => {
              _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'channel_down', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            }, 250);
            return;
          }
          else {
            if (['fire_tv_stick_4k_second_gen', 'fire_tv_stick_4k_max_second_gen'].includes(deviceType)) {
              interaction.repeat(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_CHANNEL_DOWN'});
              }, 250);
              return;
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 403 1 && sendevent '+eventListenerBinPath+' 0 0 0' });
              interaction.onRelease(() => {
                _hass.callService("androidtv", "adb_command", { entity_id: entity, command: 'sendevent '+eventListenerBinPath+' 1 403 0 && sendevent '+eventListenerBinPath+' 0 0 0 '});
              });
            }
            return;
          }
        }



        // TV Button Click
        if(buttonID == 'tv-button' && actionType == 'click') {
          if(['apple-tv', 'roku', 'nvidia-shield'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if (deviceType == 'fire_tv_cube_third_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 297'});
          }
          else if (deviceType == 'fire_tv_stick_4k_second_gen' || deviceType == 'fire_tv_stick_4k_max_second_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 300'});
          }
          else if (deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start -n com.google.android.tv/com.android.tv.MainActivity' });
          }
          else if (['onn', 'homatics'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_GUIDE'});
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 362 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 362 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // TV Button Button Hold
        if(buttonID == 'tv-button' && actionType == 'hold') {
          // no special behaviors found for this
          return;
        }



        // Settings Button Click
        if(buttonID == 'settings-button' && actionType == 'click') {
          if(['roku', 'nvidia-shield'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if (['onn'].includes(deviceFamily)) {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 83' });
          }
          else if(compatibility_mode == 'strong'  || eventListenerBinPath == 'undefined' || deviceType == 'fire_tv_cube_third_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'SETTINGS' });
          }
          else if(deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start -n com.android.tv.settings/com.android.tv.settings.MainSettings' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 249 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 249 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // Settings Button Button Hold
        if(buttonID == 'settings-button' && actionType == 'hold') {
          // no special behaviors found for this
          return;
        }



        // App Switch (recents) Button
        if(buttonID == 'app-switch-button' && actionType == 'click') {
          if(compatibility_mode == 'strong') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'RECENTS' });
          }
          else if (deviceType == 'fire_tv_stick_4k_second_gen' || deviceType == 'fire_tv_stick_4k_max_second_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 307'});
          }
          else if(eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'RECENTS' });
          }
          else if (deviceType == 'fire_tv_cube_third_gen') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 304'});
          }
          else if (deviceType == 'mi-box-s') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_APP_SWITCH' });
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 757 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 757 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
          }
          return;
        }
        // App Switch (recents) Button Hold
        if(buttonID == 'app-switch-button' && actionType == 'hold') {
          // no special behaviors found for this
          return;
        }



        // Headset Button Click
        if(buttonID == 'headset-button' && actionType == 'click') {
          if (['amazon-fire'].includes(deviceFamily)) {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent BUTTON_3'});
          }
          else if (['onn'].includes(deviceFamily)) {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_PAIRING'});
          }
          else if (['chromecast', 'nvidia-shield', 'xiaomi'].includes(deviceFamily)) {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start -n com.android.tv.settings/com.android.tv.settings.accessories.AddAccessoryActivity'});
          }
          else {
            unsupportedButton();
            return;
          }
          return;
        }
        // Headset Button Hold
        if(buttonID == 'headset-button' && actionType == 'hold') {
          // no special behaviors found for this
          return;
        }



        // Programmable 1 Button Click
        if(buttonID == 'programmable-one-button' && actionType == 'click') {
          if(['amazon-fire'].includes(deviceFamily)) {
            if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent BUTTON_1'});
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 638 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 1 638 0 && sendevent '+eventListenerBinPath+' 0 0 0' });
            }
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        }
        // Programmable 1 Button Hold
        if(buttonID == 'programmable-one-button' && actionType == 'hold') {
          if(['amazon-fire'].includes(deviceFamily)) {
            if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
              //TODO: - (spent too much time here already)
            }
            else {
              //_hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 1 638 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sleep 1 && sendevent '+eventListenerBinPath+' 1 638 0 && sendevent '+eventListenerBinPath+' 0 0 0' }); // TODO: sleep does not work as expected? (spent too much time here already)
            }
            return;
          }
        }



        // Programmable 2 Button Click
        if(buttonID == 'programmable-two-button' && actionType == 'click') {
          if(['amazon-fire'].includes(deviceFamily)) {
            if(compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent BUTTON_2'}); // this is wrong for fire_tv_4_series
            }
            else {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'sendevent '+eventListenerBinPath+' 4 4 787071 && sendevent '+eventListenerBinPath+' 1 639 1 && sendevent '+eventListenerBinPath+' 0 0 0 && sendevent '+eventListenerBinPath+' 4 4 787071 && sendevent '+eventListenerBinPath+' 1 639 0 && sendevent '+eventListenerBinPath+' 0 0 0' }); // wrong w/event0 on ftv 4
            }
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        }
        // Programmable 2 Button Hold
        if(buttonID == 'programmable-two-button' && actionType == 'hold') {
          // TODO - (spent too much time here already)
          return;
        }



        // Info Button Click
        if(buttonID == 'info-button' && actionType == 'click') {
          if(!(['homatics'].includes(deviceFamily))) {
            unsupportedButton();
          }
          else if (compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 165'});
          }
          return;
        }
        // Info Button Click
        if(buttonID == 'info-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }


        // Bookmark Button Click
        if(buttonID == 'bookmark-button' && actionType == 'click') {
          if(!(['homatics'].includes(deviceFamily))) {
            unsupportedButton();
          }
          else if (compatibility_mode == 'strong' || eventListenerBinPath == 'undefined') {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent KEYCODE_BOOKMARK'});
          }
          return;
        }
        // Bookmark Button Click
        if(buttonID == 'bookmark-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }


        // Android keycodes are 7..16 for digits 0..9; Linux input codes are 11,2..10.
        const numericButton = /^num([0-9])-button$/.exec(buttonID);
        if (numericButton) {
          if (actionType === 'hold') return;
          if (['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          } else {
            const digit = Number(numericButton[1]);
            const code = digit === 0 ? 11 : digit + 1;
            const command = compatibility_mode === 'strong' || eventListenerBinPath === 'undefined'
              ? 'adb shell input keyevent ' + (digit + 7)
              : 'sendevent ' + eventListenerBinPath + ' 1 ' + code + ' 1 && sendevent ' + eventListenerBinPath + ' 0 0 0 && sendevent ' + eventListenerBinPath + ' 1 ' + code + ' 0 && sendevent ' + eventListenerBinPath + ' 0 0 0';
            _hass.callService('androidtv', 'adb_command', { entity_id: entity, command });
          }
          return;
        }


        // Red Button Click
        if(buttonID == 'red-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 183'});
          }
          return;
        }
        // Red Button Hold
        if(buttonID == 'red-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Green Button Click
        if(buttonID == 'green-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 184'});
          }
          return;
        }
        // Green Button Hold
        if(buttonID == 'green-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Yellow Button Click
        if(buttonID == 'yellow-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 185'});
          }
          return;
        }
        // Yellow Button Hold
        if(buttonID == 'yellow-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Blue Button Click
        if(buttonID == 'blue-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 186'});
          }
          return;
        }
        // Blue Button Hold
        if(buttonID == 'blue-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Voice Button Click
        if(buttonID == 'voice-button' && actionType == 'click') {
            unsupportedButton();
            return;
        }
        // Voice Button Hold
        if(buttonID == 'voice-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Sleep Button Click
        if(buttonID == 'sleep-button' && actionType == 'click') {
          if(deviceFamily == 'roku') {
            _hass.callService("remote", "send_command", { entity_id: _config.roku_remote_entity, command: 'sleep', num_repeats: 1, delay_secs: 0, hold_secs: 0});
            return;
          }
          else {
            unsupportedButton();
            return;
          }
        }
        // Sleep Button Hold
        if(buttonID == 'sleep-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // PatchWall Button Click
        if(buttonID == 'patchwall-button' && actionType == 'click') {
          if(['xiaomi'].includes(deviceFamily)) {
              _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell am start com.mitv.tvhome.atv'});
          }
          else {
            unsupportedButton();
          }
          return;
        }
        // PatchWall Button Hold
        if(buttonID == 'patchwall-button' && actionType == 'hold') {
          // no special behaviors known for this - I'm unable to test in my region
          return;
        }



        // Input Button Click
        if(buttonID == 'input-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
          }
          else {
            _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell input keyevent 178'});
          }
          return;
        }
        // Input Button Hold
        if(buttonID == 'input-button' && actionType == 'hold') {
          // no special behaviors known for this
          return;
        }



        // Reboot Button Click
        if(buttonID == 'reboot-button' && actionType == 'click') {
          if(['apple-tv', 'roku'].includes(deviceFamily)) {
            unsupportedButton();
            return;
          }
          if(confirm('Are you sure you want to reboot '+(_hass.states[entity]?.attributes.friendly_name || entity)) == false) {
            return;
          }
          _hass.callService("androidtv", "adb_command", { entity_id: _config.entity, command: 'adb shell reboot' });
          return;
        }
        // Reboot Button Hold
        if(buttonID == 'reboot-button' && actionType == 'hold') {
          // no special actions imagined for this yet
          return;
        }



        // Search Button Click (Apple TV Remote style 2)
        if(buttonID == 'search-button' && actionType == 'click') {
          if(['apple-tv'].includes(deviceFamily)) {
            _hass.callService("media_player", "select_source", { entity_id: _config.entity, source: "Search"});
          }
          else {
            unsupportedButton();
          }
          return;
        }
        // Search Button Hold (Apple TV Remote style 2)
        if(buttonID == 'search-button' && actionType == 'hold') {
          // no special behaviors known for this - I do not own this, so I'm unable to test
          return;
        }


      // uncaught button presses land here
      //console.log('unhandled '+actionType+' action for '+buttonID);
      return;


      }
      else {
        // unhandled actiontype
        return;
      }


    }


  }

}
customElements.define('vibemote-card', VibemoteCard);


// Allow this card to appear in the card chooser menu
window.customCards = window.customCards || [];
window.customCards.push({
  type: "vibemote-card",
  name: "Vibemote Card",
  preview: true,
  description: "Remote control card for Amazon FireTV, Apple TV, Chromecast, NVIDIA Shield, onn., Roku, and Xiaomi devices"
});



// Ceate and register the card editor
class VibemoteCardEditor extends LitElement {

  static get styles() {
    return css`
      .editorDropdown { width: 100%; max-width: 26rem; }
      .editorDropdown summary {
        box-sizing: border-box;
        padding: .6em;
        border: 1px solid var(--divider-color, #777);
        border-radius: 4px;
        background: var(--secondary-background-color, #333);
        color: var(--primary-text-color, inherit);
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .editorDropdown select {
        display: block;
        box-sizing: border-box;
        width: 100%;
        max-height: min(16rem, 40vh);
        margin-top: 4px;
        font: inherit;
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color, #111);
      }
      .editorDropdown option { padding: .5em .75em; }
      .iconOverrides { margin: .4em 0 0 1em; }
      .iconOverrides > summary { cursor: pointer; overflow-wrap: anywhere; }
      .iconOverrides .editorDropdown { margin-top: .4em; }
      .refreshAppCatalog {
        display: block;
        margin-bottom: 1em;
        padding: .6em .9em;
        border: 1px solid var(--divider-color, #777);
        border-radius: 4px;
        background: var(--card-background-color, #fff);
        color: var(--primary-color, #03a9f4);
        font: inherit;
        cursor: pointer;
      }
      .refreshAppCatalog:disabled { opacity: .5; cursor: default; }
    `;
  }

  static get properties() {
    return {
      hass: {},
      _config: {},
      _refreshingCatalog: { state: true },
      _catalogRefreshError: { state: true },
    };
  }

  shouldUpdate(changedProps) {
    if (changedProps.has('_refreshingCatalog') || changedProps.has('_catalogRefreshError')) return true;
    if (changedProps.has('_config') || !changedProps.has('hass')) return true;
    const previous = changedProps.get('hass');
    if (!previous || !this.hass) return true;
    if (previous.config?.language !== this.hass.config?.language ||
        previous.entities !== this.hass.entities) return true;
    if (appCatalogState(previous, this._config) !== appCatalogState(this.hass, this._config)) return true;
    const previousSources = previous.states[this._config?.entity]?.attributes.source_list;
    const sources = this.hass.states[this._config?.entity]?.attributes.source_list;
    if (previousSources !== sources &&
        (!Array.isArray(previousSources) || !Array.isArray(sources) ||
         previousSources.length !== sources.length || previousSources.some((source, index) => source !== sources[index]))) return true;
    // Dropdowns need entity membership and friendly names, not playback state.
    this._indexEntities();
    return this._dropdownEntities.some(id =>
      (Boolean(previous.states[id]) !== Boolean(this.hass.states[id]) ||
       previous.states[id]?.attributes.friendly_name !== this.hass.states[id]?.attributes.friendly_name));
  }

  _normalizeConfig(config) {
    const normalized = { ...config };
    normalized.device_family ||= devicemap.keys().next().value;
    if (normalized.device_family === 'none') {
      normalized.device_type = 'other';
      normalized.entity = 'none';
      delete normalized.apple_tv_remote_entity;
      delete normalized.android_tv_remote_entity;
      delete normalized.roku_remote_entity;
    }
    if (normalized.defaultRemoteStyle_override === 'AL2') {
      normalized.app_launcher_relative_size ??= 0;
    }
    return normalized;
  }

  setConfig(config) {
    this._config = this._normalizeConfig(config);
  }

  configChanged(ev) {
    const target = ev.target;
    const key = target.name;
    if (!key) return;
    const value = target.type === 'checkbox' ? target.checked : target.value;
    if (this._config[key] === value) return;
    const next = { ...this._config, [key]: value };
    if (key === 'device_family') next.device_type = null;
    this._commitConfig(next);
  }

  _commitConfig(next) {
    delete next.app_catalog_entity;
    const config = this._normalizeConfig(next);
    this._config = config;
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config }, bubbles: true, composed: true,
    }));
  }

  async _refreshCatalog() {
    // Read current hass here: unrelated state changes intentionally skip render.
    const entityId = appCatalogState(this.hass, this._config)?.entity_id;
    if (!entityId || this._refreshingCatalog) return;
    this._refreshingCatalog = entityId;
    this._catalogRefreshError = undefined;
    try {
      await this.hass.callService('homeassistant', 'update_entity', { entity_id: entityId });
    } catch {
      const catalog = appCatalogState(this.hass, this._config);
      this._catalogRefreshError = catalog?.entity_id === entityId ? catalog : undefined;
    } finally {
      this._refreshingCatalog = undefined;
    }
  }

  translateToUsrLang(englishString) {
    return translationmap.get(this.hass.config?.language)?.[englishString] ?? englishString;
  }

  _indexEntities() {
    if (!this._platformEntities || this._entityRegistry !== this.hass.entities) {
      this._entityRegistry = this.hass.entities;
      this._platformEntities = new Map();
      this._dropdownEntities = [];
      for (const [id, entry] of Object.entries(this.hass.entities || {})) {
        if (!this._platformEntities.has(entry.platform)) this._platformEntities.set(entry.platform, []);
        this._platformEntities.get(entry.platform).push(id);
        if (id.startsWith('media_player.') || id.startsWith('remote.')) this._dropdownEntities.push(id);
      }
    }
  }

  getEntitiesByPlatform(platformName) {
    this._indexEntities();
    return (this._platformEntities.get(platformName) || []).filter(id => this.hass.states[id]);
  }

  getMediaPlayerEntitiesByPlatform(platformName) {
    return this.getEntitiesByPlatform(platformName).filter(id => id.startsWith('media_player.'));
  }

  getRemoteEntitiesByPlatform(platformName) {
    return this.getEntitiesByPlatform(platformName)
      .filter(id => id.startsWith('remote.') && !/Supports/i.test(id));
  }

  _renderDropdown(name, label, options, saved, onChange = this.configChanged) {
    const choices = options.flatMap(option => option.options || [option]);
    const value = choices.some(option => option.value === saved) ? saved : choices[0]?.value || '';
    const selected = choices.find(option => option.value === value);
    const close = menu => {
      menu.open = false;
      menu.querySelector('summary').focus();
    };
    const renderOption = option => html`<option value=${option.value}
      ?selected=${option.value === value} ?disabled=${option.disabled}>${option.label}</option>`;
    // A size > 1 keeps the list in the editor's scroll flow instead of opening
    // a browser popup, whose height cannot be constrained to the HA dialog.
    return html`
      <details class="editorDropdown ${name === 'defaultRemoteStyle_override' ? 'remoteStyleMenu' : ''}"
        @focusout=${ev => {
          if (!ev.currentTarget.contains(ev.relatedTarget)) ev.currentTarget.open = false;
        }}
        @keydown=${ev => {
          if (ev.key === 'Escape') {
            ev.preventDefault(); ev.stopPropagation(); close(ev.currentTarget);
          }
        }}>
        <summary id=${name + '_label'}>${label}: ${selected?.label || ''}</summary>
        <select name=${name} id=${name} aria-labelledby=${name + '_label'} size=${Math.max(2, Math.min(8, choices.length))} .value=${value}
          @change=${onChange}
          @click=${ev => {
            if (ev.target.tagName === 'OPTION' && !ev.target.disabled) close(ev.currentTarget.closest('details'));
          }}
          @keydown=${ev => {
            if (ev.key === 'Enter') { ev.preventDefault(); close(ev.currentTarget.closest('details')); }
          }}>
          ${repeat(options, option => option.options ? 'group:' + option.label : option.value,
            option => option.options
              ? html`<optgroup label=${option.label}>${repeat(option.options, item => item.value, renderOption)}</optgroup>`
              : renderOption(option))}
        </select>
      </details>
    `;
  }

  getDeviceFamiliesDropdown(value) {
    return this._renderDropdown('device_family', this.translateToUsrLang('Device Family'),
      [...devicemap].map(([family, { meta }]) => ({ value: family,
        label: this.translateToUsrLang(meta.friendlyName), disabled: !meta.supported })), value);
  }

  _renderEntityDropdown(name, label, entities, saved) {
    return html`${this._renderDropdown(name, label, [
      { value: '', label: ' - - - - ' },
      ...entities.map(id => ({ value: id, label: this.hass.states[id].attributes.friendly_name || id })),
    ], saved)}<br><br>`;
  }

  getMediaPlayerEntityDropdown() {
    const family = this._config.device_family;
    if (family === 'none') return;
    const [platform, label] = family === 'apple-tv'
      ? ['apple_tv', 'Apple TV Media Player']
      : family === 'roku' ? ['roku', 'Roku Media Player'] : ['androidtv', 'Android Debug Bridge'];
    const entity = this.translateToUsrLang('Entity');
    const heading = ['he', 'fr'].includes(this.hass.config?.language)
      ? `${entity} ${label}` : `${label} ${entity}`;
    return this._renderEntityDropdown('entity', heading,
      this.getMediaPlayerEntitiesByPlatform(platform), this._config.entity);
  }

  getAssociatedRemoteEntityDropdown() {
    const family = this._config.device_family;
    if (family === 'amazon-fire' || family === 'none') return;
    const [name, platform, label] = family === 'apple-tv'
      ? ['apple_tv_remote_entity', 'apple_tv', 'Apple TV Remote']
      : family === 'roku' ? ['roku_remote_entity', 'roku', 'Roku Remote']
        : ['android_tv_remote_entity', 'androidtv_remote', 'Android TV Remote'];
    const optional = name === 'android_tv_remote_entity';
    let heading = `${this.translateToUsrLang('Associated')} ${label} ${this.translateToUsrLang('Entity')}`;
    if (optional) heading += ` (${this.translateToUsrLang('optional')})`;
    if (this.hass.config?.language === 'he') heading = `ישות משויכת ל-${label}`;
    if (optional && this.hass.config?.language === 'fr') heading = 'Entité Android TV Remote Associé (optionnel)';
    return this._renderEntityDropdown(name, heading,
      this.getRemoteEntitiesByPlatform(platform), this._config[name]);
  }

  getDeviceTypeDropdown(value, label) {
    if (this._config.device_family === 'none') return;
    const categories = Object.entries(devicemap.get(this._config.device_family) || {})
      .filter(([name]) => name !== 'meta');
    const known = categories.some(([, entries]) => Object.hasOwn(entries, value));
    const options = categories.map(([name, entries]) => {
      const choices = Object.entries(entries).map(([id, device]) => ({
        value: id, label: device.friendlyName, disabled: !device.supported,
      }));
      return name === 'noCategory' ? choices : [{ label: name, options: choices }];
    }).flat();
    if (!known) options.unshift({ value: '', label: ' - - - choose one - - - ', disabled: true });
    return html`${this._renderDropdown('device_type', label, options, known ? value : '')}<br><br>`;
  }

  getRemoteStyleDropdown(deviceName) {
    const options = [
      { value: '', label: `${this.translateToUsrLang('Default for')} ${deviceName}` },
      { value: 'AF1', label: `Amazon Fire ${this.translateToUsrLang('style')} 1` },
      { value: 'AF2', label: `Amazon Fire ${this.translateToUsrLang('style')} 2` },
      { value: 'AF3', label: `Amazon Fire ${this.translateToUsrLang('style')} 3` },
      { value: 'AF4', label: `Amazon Fire ${this.translateToUsrLang('style')} 4` },
      { value: 'AF5', label: `Amazon Fire ${this.translateToUsrLang('style')} 5` },
      { value: 'AF6', label: `Amazon Fire ${this.translateToUsrLang('style')} 6` },
      { value: 'AFJTV', label: `Amazon Fire JVC TV` },
      { value: 'AFXF2', label: `Amazon Fire Xiaomi F2` },
      { value: 'AR1', label: `Apple TV ${this.translateToUsrLang('remote style')} 1` },
      { value: 'AR2', label: `Apple TV ${this.translateToUsrLang('remote style')} 2` },
      { value: 'AR3', label: `Apple TV ${this.translateToUsrLang('remote style')} 3` },
      { value: 'CC1', label: `Chromecast (snow)` },
      { value: 'CC2', label: `Chromecast (sky)` },
      { value: 'CC3', label: `Chromecast (sunrise)` },
      { value: 'HO1', label: `Homatics ${this.translateToUsrLang('style')} 1` },
      { value: 'HO2', label: `Homatics ${this.translateToUsrLang('style')} 2` },
      { value: 'HO3', label: `Homatics ${this.translateToUsrLang('style')} 3` },
      { value: 'HO4', label: `Homatics ${this.translateToUsrLang('style')} 4` },
      { value: 'NS1', label: `NVIDIA Shield ${this.translateToUsrLang('style')} 1` },
      { value: 'NS2', label: `NVIDIA Shield ${this.translateToUsrLang('style')} 2` },
      { value: 'ON1', label: `onn. ${this.translateToUsrLang('style')} 1` },
      { value: 'ON2', label: `onn. ${this.translateToUsrLang('style')} 2` },
      { value: 'RVRP', label: `Roku Voice ${this.translateToUsrLang('remote')} Pro` },
      { value: 'RVR', label: `Roku Voice ${this.translateToUsrLang('remote')}` },
      { value: 'RSR', label: `Roku Simple ${this.translateToUsrLang('remote')}` },
      { value: 'RHR', label: `Hisense Roku TV ${this.translateToUsrLang('remote')}` },
      { value: 'RTR', label: `TCL Roku TV ${this.translateToUsrLang('remote')}` },
      { value: 'RWR', label: `Westinghouse Roku TV ${this.translateToUsrLang('remote')}` },
      { value: 'XM1', label: `Xiaomi Mi ${this.translateToUsrLang('style')} 1` },
      { value: 'XM2', label: `Xiaomi Mi ${this.translateToUsrLang('style')} 2` },
      { value: 'AL1', label: `${this.translateToUsrLang('App Launcher')} 1` },
      { value: 'AL2', label: `${this.translateToUsrLang('App Launcher')} 2` },
    ];
    return this._renderDropdown('defaultRemoteStyle_override', this.translateToUsrLang('Remote Style'),
      options, this._config.defaultRemoteStyle_override || '');
  }

  getCompatibilityModeDropdown(optionValue, deviceFriendlyName){
    if(['apple-tv', 'chromecast', 'homatics', 'nvidia-shield', 'onn', 'roku', 'none'].includes(this._config.device_family)) { return; }
    if(['xiaomi-tv-stick-4k', 'fire_tv_stick_4k_max_second_gen', 'fire_tv_stick_4k_second_gen'].includes(this._config.device_type)) { return; }
    return html`${this._renderDropdown('compatibility_mode', this.translateToUsrLang('Compatibility Mode'), [
      { value: 'default', label: `${this.translateToUsrLang('Default for')} ${deviceFriendlyName}` },
      { value: 'strong', label: this.translateToUsrLang('Strong (Slower)') },
      ...Array.from({ length: 14 }, (_, i) => ({ value: 'event' + i, label: 'event' + i })),
    ], optionValue || 'default')}<br><br>`;
  }


  _changeIconOverride(id, key, value) {
    const next = { ...this._config };
    const overrides = { ...next.icon_overrides };
    const settings = { ...overrides[id] };
    if (value === 'inherit') delete settings[key];
    else settings[key] = value === 'true';
    if (Object.keys(settings).length) next.icon_overrides = { ...overrides, [id]: settings };
    else {
      delete overrides[id];
      if (Object.keys(overrides).length) next.icon_overrides = overrides;
      else delete next.icon_overrides;
    }
    this._commitConfig(next);
  }

  _iconOverrides(app, number) {
    if (!app?.icon) return '';
    const { id, name } = app;
    const settings = this._config.icon_overrides?.[id];
    const on = this.translateToUsrLang('On');
    const off = this.translateToUsrLang('Off');
    const field = (key, label) => this._renderDropdown(`${key}_${number}`, this.translateToUsrLang(label), [
      { value: 'inherit', label: `${this.translateToUsrLang('Card default')} (${this._config[key] === true ? on : off})` },
      { value: 'true', label: on },
      { value: 'false', label: off },
    ], String(settings?.[key] ?? 'inherit'), ev => this._changeIconOverride(id, key, ev.target.value));
    return html`<details class="iconOverrides">
      <summary>${this.translateToUsrLang('Icon settings')} · ${name}</summary>
      ${field('adaptive_icon_backgrounds', 'Adaptive icon backgrounds')}
      ${iconSetting(this._config, id, 'adaptive_icon_backgrounds')
        ? field('adaptive_icon_contrast', 'Improve logo contrast') : ''}
    </details>`;
  }

  getAppChoiceOptionMenus(remoteStyle) {
    if (this._config.device_family === 'none' || !appButtonMax[remoteStyle]) return;
    let count = appButtonMax[remoteStyle];
    if (remoteStyle === 'AL1' || remoteStyle === 'AL2') {
      // Show existing slots (including gaps) plus a spare instead of creating
      // catalog-size squared option elements. Selecting the spare adds another.
      count = launcherSlotCount(this._config, 1);
    }
    const catalog = appCatalogState(this.hass, this._config);
    const usesNativeSources = ['apple-tv', 'roku'].includes(this._config.device_family);
    const discoveredApps = deviceApps(this.hass, this._config);
    const savedApps = savedDeviceApps(this.hass, this._config);
    const apps = (discoveredApps || []).map(app => ['source:' + encodeURIComponent(app.id), app.name]);
    // Keep bundled system functions and configuration-derived inputs/custom
    // launchers alongside installed apps, using their existing command IDs.
    const shortcuts = [...getAppMap(this._config)]
      .filter(([id, app]) => (id.startsWith('function-') || !baseAppMap.has(id)) &&
        (!app.deviceFamily || app.deviceFamily.includes(this._config.device_family)))
      .map(([value, app]) => ({ value, label: app.friendlyName }));
    const appValues = new Set(apps.map(([id]) => id));
    const heading = this.translateToUsrLang('App Launch Button');
    return html`
      <br>
      ${!usesNativeSources ? html`
        <p role="status" class="appCatalogStatus">${!catalog
          ? 'No installed-app catalog found for this TV. Add Vibemote under Settings → Devices & services using the same ADB media player selected in this card. Raw running processes are not offered as apps.'
          : ['unavailable', 'unknown'].includes(catalog.state)
            ? 'The installed-app catalog is unavailable or still scanning. Check the Vibemote integration and TV connection.'
            : `Using ${catalog.attributes.vibemote_entity}: ${catalog.attributes.apps.length} installed apps. System apps ${catalog.attributes.include_system_apps === true ? 'included' : 'excluded'}.`}</p>
        <button type="button" class="refreshAppCatalog" ?disabled=${!catalog?.entity_id || Boolean(this._refreshingCatalog)}
          @click=${this._refreshCatalog}>${this._refreshingCatalog === catalog?.entity_id && this._refreshingCatalog
            ? 'Refreshing app catalog…' : 'Refresh app catalog'}</button>
        ${this._catalogRefreshError && this._catalogRefreshError === catalog
          ? html`<p role="alert">Unable to refresh the app catalog. Check the TV connection and try again.</p>` : ''}
      ` : ''}
      ${catalog || !usesNativeSources ? html`
        <label>
          <input type="checkbox" name="adaptive_icon_backgrounds"
            .checked=${this._config.adaptive_icon_backgrounds === true} @change=${this.configChanged}>
          ${this.translateToUsrLang('Adaptive icon backgrounds')}
        </label>
        ${this._config.adaptive_icon_backgrounds === true ? html`
          <br>
          <label>
            <input type="checkbox" name="adaptive_icon_contrast"
              .checked=${this._config.adaptive_icon_contrast === true} @change=${this.configChanged}>
            ${this.translateToUsrLang('Improve logo contrast')}
          </label>
        ` : ''}
        <br><br>
      ` : ''}
      ${Array.from({ length: count }, (_, index) => {
        const number = index + 1;
        const configured = this._config['app_launch_' + number];
        const saved = typeof configured === 'string' ? configured : '';
        const alias = saved.startsWith('source:') && resolveDeviceApp(discoveredApps, decodeSource(saved));
        const value = appValues.has(saved) ? saved : alias ? 'source:' + encodeURIComponent(alias.id) : saved;
        return html`${this._renderDropdown('app_launch_' + number, `${heading} ${number}`, [
          { value: '', label: ' - - - - ' },
          ...apps.map(([id, name]) => ({ value: id, label: name })),
          ...shortcuts,
        ], value)}${saved.startsWith('source:') ? this._iconOverrides(resolveDeviceApp(savedApps, decodeSource(saved)), number) : ''}<br>`;
      })}
    `;
  }

  getALConfigOptions(remoteStyle){
    if(remoteStyle && remoteStyle=="AL1"){
      return html `
        <label for="useCustomSkinCheckbox">
          <input type="checkbox" id="useCustomSkinCheckbox" name="useCustomSkin" ?checked=${this._config.useCustomSkin===true} @change=${this.configChanged}>&nbsp;
          ${this.translateToUsrLang('Custom Remote Skin')}:&nbsp;&nbsp;<input type="color" name="skin" id="skin" .value=${this._config.skin || '#4682b4'} @change=${this.configChanged}>
        </label>
        <br><br><hr><br>
      `;
    }
    if(remoteStyle && remoteStyle=="AL2"){
      return html `
        <label for="hideFramesCheckbox">
          <input type="checkbox" id="hideFramesCheckbox" name="hide_button_group_frame" ?checked=${this._config.hide_button_group_frame===true} @change=${this.configChanged}>&nbsp;
          ${this.translateToUsrLang('Hide frames around button groups')}
        </label>
        <br><br>
        <label for="useCustomSkinCheckbox">
          <input type="checkbox" id="useCustomSkinCheckbox" name="useCustomSkin" ?checked=${this._config.useCustomSkin===true} @change=${this.configChanged}>&nbsp;
          ${this.translateToUsrLang('Custom Remote Skin')}:&nbsp;&nbsp;<input type="color" name="skin" id="skin" .value=${this._config.skin || '#4682b4'} @change=${this.configChanged}>
        </label>
        <br><br>
          ${this._renderDropdown('dpad_style', this.translateToUsrLang('DPad Style'), [
            { value: 'amazon-fire', label: 'Amazon Fire' },
            { value: 'apple-tv-black', label: `Apple TV ${this.translateToUsrLang('black')}` },
            { value: 'apple-tv-silver', label: `Apple TV ${this.translateToUsrLang('silver')}` },
            { value: 'chromecast', label: 'Chromecast' },
            { value: 'xiaomi', label: 'Xiaomi' },
            { value: 'minimal', label: this.translateToUsrLang('Minimal') },
          ], this._config.dpad_style || 'amazon-fire')}
        <br><br><hr><br>
      `;
    }
  }

  getChromecastMediaControls(remoteStyle) {
    if (['CC1', 'CC2', 'CC3'].includes(remoteStyle)) {
        return html`
          <label for="showMediaControlsCheckbox">
            <input type="checkbox" id="showMediaControlsCheckbox" name="show_media_controls"
              ?checked=${this._config.show_media_controls === true} @change=${this.configChanged}>&nbsp; ${this.translateToUsrLang("Show Media Controls")}
          </label>
          <br>`;
    }
  }

  render() {
    if (!this.hass || !this._config) {
      return html``;
    }

    var appLauncherRelativeScaleSlide = '';
    if(this._config.defaultRemoteStyle_override == 'AL2') {
      appLauncherRelativeScaleSlide = html `
        <br>
        <label for="relativefader">${this.translateToUsrLang('App Launcher Relative Scale')}:&nbsp;
          <input type="range" min="-25" max="75" .value=${this._config.app_launcher_relative_size} id="app_launcher_relative_size" name="app_launcher_relative_size" @change=${this.configChanged} style="width: 40ch;">
        </label>
        <br>`;
    }

    // Get current device's Attributes AND use any applicable overrides from user conf
    const getDeviceAttribute = attribute => deviceAttributeQuery(attribute, this._config);
    const familyName = devicemap.get(this._config.device_family)?.meta.friendlyName || this._config.device_family;
    const modelLabel = this.translateToUsrLang('Device Model');
    const deviceModelSelectorLabel = this.hass.config?.language === 'he'
      ? `${modelLabel} ${familyName}` : `${familyName} ${modelLabel}`;

    if(this._config.device_type == null || this._config.device_type == '') {
      return html`
        <p class="vibemoteFrontendVersion">Vibemote frontend ${VibemoteFrontendVersion}</p>
        ${this.getDeviceFamiliesDropdown(this._config.device_family)}
        <br>

        ${this.getDeviceTypeDropdown(this._config.device_type, deviceModelSelectorLabel)}`;
    }
    else {

      return html`
        <p class="vibemoteFrontendVersion">Vibemote frontend ${VibemoteFrontendVersion}</p>
        ${this.getDeviceFamiliesDropdown(this._config.device_family)}
        <br>

        ${this.getDeviceTypeDropdown(this._config.device_type, deviceModelSelectorLabel)}

        ${this.getMediaPlayerEntityDropdown()}

        ${this.getAssociatedRemoteEntityDropdown()}

        <hr>

        <br>
        ${this._renderDropdown('scale_mode', this.translateToUsrLang('Scale mode'), [
          { value: 'fixed', label: this.translateToUsrLang('Fixed percentage') },
          { value: 'viewport-height', label: this.translateToUsrLang('Viewport height') },
          { value: 'viewport-width', label: this.translateToUsrLang('Viewport width') },
        ], this._config.scale_mode || 'fixed')}
        <br><br>
        <label for="scale">${this.translateToUsrLang('Scale')}:&nbsp;
          <input type="number" min="1" step="1" required .value=${String(this._config.scale || 100)} id="scale" name="scale"
            @change=${(ev) => { if (ev.target.validity.valid) this.configChanged(ev); }}
            style="padding: .6em; font-size: 1em; width: 6em;">&nbsp;%
        </label>
        <br>
        ${appLauncherRelativeScaleSlide}

        <br>
        ${this.getRemoteStyleDropdown(getDeviceAttribute('friendlyName'))}
        <br>
        <br>
        ${this.getChromecastMediaControls(getDeviceAttribute("defaultRemoteStyle"))}

        ${this.getCompatibilityModeDropdown(this._config.compatibility_mode, getDeviceAttribute('friendlyName'))}

        ${this.getAppChoiceOptionMenus(getDeviceAttribute("defaultRemoteStyle"))}
        <br>
        <hr>
        <br>
        ${this.getALConfigOptions(getDeviceAttribute("defaultRemoteStyle"))}

        <label for="visible_name_text">${this.translateToUsrLang('Visible Device Name')}:<br>
          <input type="text" maxlength="15" .value=${ this._config.visible_name_text || ''} id="visible_name_text" name="visible_name_text" @change=${this.configChanged} @focusout=${this.configChanged} @keyup=${this.configChanged} style="padding: .6em; font-size: 1em; width: 10rem;">
        </label>
        <br>
        <br>
        ${this._renderDropdown('name_position', this.translateToUsrLang('Name Position'),
          ['hidden', 'top', 'bottom'].map(value => ({ value, label: this.translateToUsrLang(value) })),
          this._config.name_position || 'hidden')}<br>
        <br>
        <label for="visible_name_text_color">${this.translateToUsrLang('Device Name Text Color')}:<br><input type="color" name="visible_name_text_color" id="visible_name_text_color" .value=${this._config.visible_name_text_color || '#000000'} @change=${this.configChanged}></label>

    `;
   }
  }
}

customElements.define("vibemote-card-editor", VibemoteCardEditor);
