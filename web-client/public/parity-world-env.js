// Pure-DOM Tier-0 Live World Environment & Effects panel.
// Zero unsafe markup sinks, zero dynamic code execution, zero external deps,
// zero browser globals required at module import time.

function clearChildren(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function fmtNum(v, digits = 2) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '0.00';
}

function fmtTime(clock) {
  if (!clock) return '--:--';
  const hh = String(clock.hour ?? 0).padStart(2, '0');
  const mm = String(clock.minute ?? 0).padStart(2, '0');
  const phase = clock.isDay ? 'Day' : 'Night';
  return `${hh}:${mm} (${phase})`;
}

function formatEffectLabel(fx) {
  if (!fx || typeof fx !== 'object') return 'unknown';
  const name = fx.effectName ?? fx.type ?? 'effect';
  const label = fx.label ? ` [${fx.label}]` : '';
  if (fx.type === 'PlayClientEffectLocMessage' && fx.location) {
    return `${name}${label} @ (${fmtNum(fx.location.x, 1)}, ${fmtNum(fx.location.y, 1)}, ${fmtNum(fx.location.z, 1)})`;
  }
  const target = fx.objectId ? ` -> ${fx.objectId}` : '';
  const hp = fx.hardpoint ? `:${fx.hardpoint}` : '';
  return `${name}${label}${target}${hp}`;
}

function formatSlowDownLabel(sd) {
  if (!sd || typeof sd !== 'object') return 'slowdown';
  return `slowdown ${sd.source ?? '0'} -> ${sd.target ?? '0'} (len ${fmtNum(sd.coneLength, 1)}, exp ${sd.expireTime ?? 0}ms)`;
}

function makeSection(doc, titleText, className) {
  const section = doc.createElement('section');
  section.className = className;
  const heading = doc.createElement('h3');
  heading.textContent = titleText;
  section.appendChild(heading);
  return section;
}

function makeLabeledRow(doc, labelText) {
  const row = doc.createElement('div');
  row.className = 'parity-world-env-row';
  const label = doc.createElement('span');
  label.className = 'parity-world-env-label';
  label.textContent = labelText;
  const value = doc.createElement('span');
  value.className = 'parity-world-env-value';
  value.textContent = '';
  row.appendChild(label);
  row.appendChild(value);
  return { row, value };
}

function makeNumberInput(doc, name, labelText, initialValue, step = '0.25') {
  const wrap = doc.createElement('label');
  wrap.className = 'parity-world-env-field';
  const caption = doc.createElement('span');
  caption.textContent = labelText;
  const input = doc.createElement('input');
  input.type = 'number';
  input.name = name;
  input.step = step;
  input.value = String(initialValue ?? 0);
  wrap.appendChild(caption);
  wrap.appendChild(input);
  return { wrap, input };
}

export function mountWorldEnvPanel(container, runtime, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const doc = options.document ?? container?.ownerDocument ?? globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountWorldEnvPanel requires a valid DOM document');
  }
  if (!container || typeof container.appendChild !== 'function') {
    throw new TypeError('mountWorldEnvPanel requires a valid container element');
  }
  if (!runtime || typeof runtime !== 'object') {
    throw new TypeError('mountWorldEnvPanel requires a runtime instance');
  }

  const onPacket = typeof options.onPacket === 'function' ? options.onPacket : null;
  const listeners = [];
  let destroyed = false;

  function listen(target, event, handler) {
    target.addEventListener(event, handler);
    listeners.push({ target, event, handler });
  }

  const el = doc.createElement('div');
  el.className = 'parity-world-env-panel';
  if (el.dataset) {
    el.dataset.parityTier = '0';
  }
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('data-parity-tier', '0');
  }

  // Cutscene banner (hidden when inactive)
  const cutsceneBanner = doc.createElement('div');
  cutsceneBanner.className = 'parity-world-env-cutscene';
  cutsceneBanner.hidden = true;
  cutsceneBanner.textContent = '';
  el.appendChild(cutsceneBanner);

  // Header
  const header = doc.createElement('h2');
  header.className = 'parity-world-env-title';
  header.textContent = 'World Environment & Effects';
  el.appendChild(header);

  // Scene & Time
  const sceneSection = makeSection(doc, 'Scene & Time', 'parity-world-env-scene');
  const sceneRow = makeLabeledRow(doc, 'Scene');
  const timeRow = makeLabeledRow(doc, 'Time');
  const epochRow = makeLabeledRow(doc, 'Epoch');
  const solarRow = makeLabeledRow(doc, 'Solar');
  sceneSection.appendChild(sceneRow.row);
  sceneSection.appendChild(timeRow.row);
  sceneSection.appendChild(epochRow.row);
  sceneSection.appendChild(solarRow.row);
  el.appendChild(sceneSection);

  // Weather & Wind
  const weatherSection = makeSection(doc, 'Weather & Wind', 'parity-world-env-weather');
  const weatherTypeRow = makeLabeledRow(doc, 'Condition');
  const windRow = makeLabeledRow(doc, 'Wind');
  const atmosphereRow = makeLabeledRow(doc, 'Cloud / Rain / Fog');
  weatherSection.appendChild(weatherTypeRow.row);
  weatherSection.appendChild(windRow.row);
  weatherSection.appendChild(atmosphereRow.row);
  el.appendChild(weatherSection);

  // Active Effects & Slowdowns
  const effectsSection = makeSection(doc, 'Active Effects', 'parity-world-env-effects');
  const effectsEmpty = doc.createElement('div');
  effectsEmpty.className = 'parity-world-env-empty';
  effectsEmpty.textContent = 'No active effects';
  const effectsList = doc.createElement('ul');
  effectsList.className = 'parity-world-env-effect-list';
  effectsSection.appendChild(effectsEmpty);
  effectsSection.appendChild(effectsList);
  el.appendChild(effectsSection);

  // Music
  const musicSection = makeSection(doc, 'Music', 'parity-world-env-music');
  const musicRow = makeLabeledRow(doc, 'Track');
  musicSection.appendChild(musicRow.row);
  el.appendChild(musicSection);

  // Outdoor movement controls
  const moveSection = makeSection(doc, 'Outdoor Movement', 'parity-world-env-movement');
  const posRow = makeLabeledRow(doc, 'Position');
  const seqRow = makeLabeledRow(doc, 'Sequence / Sync');
  moveSection.appendChild(posRow.row);
  moveSection.appendChild(seqRow.row);

  const form = doc.createElement('form');
  form.className = 'parity-world-env-move-form';
  const xField = makeNumberInput(doc, 'x', 'X', 0);
  const yField = makeNumberInput(doc, 'y', 'Y', 0);
  const zField = makeNumberInput(doc, 'z', 'Z', 0);
  const yawField = makeNumberInput(doc, 'yaw', 'Yaw', 0, '0.05');
  const speedField = makeNumberInput(doc, 'speed', 'Speed', 0, '0.5');

  const sendBtn = doc.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.className = 'parity-world-env-send-btn';
  sendBtn.textContent = 'Send Transform';

  form.appendChild(xField.wrap);
  form.appendChild(yField.wrap);
  form.appendChild(zField.wrap);
  form.appendChild(yawField.wrap);
  form.appendChild(speedField.wrap);
  form.appendChild(sendBtn);
  moveSection.appendChild(form);
  el.appendChild(moveSection);

  const moveInputs = [xField.input, yField.input, zField.input, yawField.input, speedField.input];
  const dirtyInputs = new Set();
  for (const input of moveInputs) {
    listen(input, 'input', () => { dirtyInputs.add(input); });
    listen(input, 'change', () => { dirtyInputs.add(input); });
  }

  function submitTransform(ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    if (destroyed || typeof runtime.buildTransformPacket !== 'function') return;

    const readNum = (input, fallback) => {
      const n = Number(input.value);
      return Number.isFinite(n) ? n : fallback;
    };

    const payload = {
      position: {
        x: readNum(xField.input, 0),
        y: readNum(yField.input, 0),
        z: readNum(zField.input, 0),
      },
      yaw: readNum(yawField.input, 0),
      speed: readNum(speedField.input, 0),
      useLookAtYaw: true,
    };

    dirtyInputs.clear();
    const packet = runtime.buildTransformPacket(payload);
    if (onPacket) onPacket(packet, payload);
  }

  listen(form, 'submit', submitTransform);

  function update(snapshot) {
    if (destroyed || !snapshot || typeof snapshot !== 'object') return;

    // Scene & Time
    const scene = snapshot.scene ?? {};
    const clock = snapshot.clock ?? {};
    sceneRow.value.textContent = scene.sceneName || '(none)';
    timeRow.value.textContent = `${fmtTime(clock)} | ratio ${fmtNum(clock.timeRatio, 3)}`;
    epochRow.value.textContent = clock.epochSeconds == null ? '--' : String(Math.floor(clock.epochSeconds));
    const solar = clock.solar ?? {};
    solarRow.value.textContent = `elev ${fmtNum(solar.elevation, 2)} | int ${fmtNum(solar.intensity, 2)}`;

    // Weather & Wind
    const weather = snapshot.weather ?? {};
    const wind = Array.isArray(weather.wind) ? weather.wind : [0, 0, 0];
    weatherTypeRow.value.textContent = `${weather.label ?? 'Clear'} (#${weather.index ?? 0})`;
    windRow.value.textContent = `(${fmtNum(wind[0], 2)}, ${fmtNum(wind[1], 2)}, ${fmtNum(wind[2], 2)}) | ${fmtNum(weather.windSpeed, 2)} m/s`;
    atmosphereRow.value.textContent = `cloud ${fmtNum(weather.cloud, 2)} | rain ${fmtNum(weather.rain, 2)} | fog ${fmtNum(weather.fog, 2)}`;

    // Active effects + slowdowns
    const fxList = Array.isArray(snapshot.effects) ? snapshot.effects : [];
    const sdList = Array.isArray(snapshot.slowDowns) ? snapshot.slowDowns : [];
    clearChildren(effectsList);
    if (fxList.length === 0 && sdList.length === 0) {
      effectsEmpty.hidden = false;
    } else {
      effectsEmpty.hidden = true;
      for (const fx of fxList) {
        const li = doc.createElement('li');
        li.className = 'parity-world-env-effect-item';
        li.textContent = formatEffectLabel(fx);
        effectsList.appendChild(li);
      }
      for (const sd of sdList) {
        const li = doc.createElement('li');
        li.className = 'parity-world-env-slowdown-item';
        li.textContent = formatSlowDownLabel(sd);
        effectsList.appendChild(li);
      }
    }

    // Music
    const music = snapshot.music;
    if (music && music.musicName) {
      const loopLabel = music.loop ? 'loop' : 'once';
      musicRow.value.textContent = `${music.musicName} (${loopLabel})`;
    } else {
      musicRow.value.textContent = 'None';
    }

    // Cutscene banner
    const cutscene = snapshot.cutscene;
    if (cutscene && cutscene.cutSceneName) {
      cutsceneBanner.hidden = false;
      cutsceneBanner.textContent = `Cutscene: ${cutscene.cutSceneName}`;
    } else {
      cutsceneBanner.hidden = true;
      cutsceneBanner.textContent = '';
    }

    // Movement readout & input sync
    const mv = snapshot.movement ?? {};
    const pos = mv.position ?? { x: 0, y: 0, z: 0 };
    posRow.value.textContent = `(${fmtNum(pos.x, 2)}, ${fmtNum(pos.y, 2)}, ${fmtNum(pos.z, 2)}) yaw ${fmtNum(mv.yaw, 2)}`;
    seqRow.value.textContent = `seq ${mv.sequenceNumber ?? 0} | sync ${mv.syncStamp ?? 0} | spd ${fmtNum(mv.speed, 1)}`;
    const syncInput = (input, nextValue) => {
      if (dirtyInputs.has(input)) return;
      if (doc && doc.activeElement === input) return;
      input.value = String(nextValue);
    };
    syncInput(xField.input, pos.x ?? 0);
    syncInput(yField.input, pos.y ?? 0);
    syncInput(zField.input, pos.z ?? 0);
    syncInput(yawField.input, mv.yaw ?? 0);
    syncInput(speedField.input, mv.speed ?? 0);
  }

  container.appendChild(el);

  const unsubscribe = typeof runtime.subscribe === 'function'
    ? runtime.subscribe(update)
    : () => {};

  if (typeof runtime.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unsubscribe();
    for (const entry of listeners) {
      if (entry.target && typeof entry.target.removeEventListener === 'function') {
        entry.target.removeEventListener(entry.event, entry.handler);
      }
    }
    listeners.length = 0;
    if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
      el.parentNode.removeChild(el);
    }
  }

  return {
    el,
    update,
    destroy,
  };
}
