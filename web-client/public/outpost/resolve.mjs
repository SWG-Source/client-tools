import { compareVersions, dependencyIssue, needsBase, TYPOGRAPHY, VITALS_TEXT, validateProfile } from './model.mjs';

import { resolveEffects } from './adapters/index.mjs';

const PALETTE = 'web.palette/1';
const ACCENT = 'web.accent/1';
const HUD = 'web.hud/1';
const PAINTING = 'web.painting/1';

// Catalogs are validated at intake. A saved profile can still refer to releases
// or revisions that aren't available in the current catalog.
function collectPins(catalog, profile, result) {
  const projects = new Map(catalog.projects.map(project => [project.id, project]));
  const collections = new Map(catalog.collections.map(collection => [collection.id, collection]));
  const title = id => projects.get(id)?.title ?? id;
  const pins = new Map();
  const roots = new Set();

  function include({ project, version }, source, dependent = null) {
    const key = `${project}@${version}`;
    if (!dependent) roots.add(project);
    if (!pins.has(key)) {
      const release = projects.get(project)?.releases.find(row => row.manifest.version === version);
      pins.set(key, { project, version, manifest: release?.manifest, paths: [] });
    }
    const { manifest, paths } = pins.get(key);
    const path = `${source} → ${dependent ? 'requires ' : ''}${title(project)} ${version}`;
    paths.push(path);

    // Both dependency types terminate in a leaf. Preserve every reason for
    // the pin, including paths which lose a later choice of text size.
    if (dependent && manifest) {
      const issue = dependencyIssue(dependent, manifest);
      if (issue) result.issues.push(`${path} · ${issue}`);
    } else if (!dependent && needsBase(manifest)) {
      for (const [project, version] of Object.entries(manifest.requires))
        include({ project, version }, path, manifest);
    }
  }

  for (const ref of profile.items) include(ref, 'Personal pin');
  for (const selection of profile.collections) {
    const collection = collections.get(selection.id);
    const source = `${collection?.title ?? selection.id} · revision ${selection.revision}`;
    const revision = collection?.revisions.find(row => row.revision === selection.revision);
    if (!revision) {
      result.issues.push(`${source} is unavailable. Choose another revision or remove this collection.`);
      continue;
    }
    for (const ref of revision.required) include(ref, `${source} · required`);
    const extras = new Map(revision.optional.map(ref => [ref.project, ref]));
    for (const id of selection.choices) {
      const ref = extras.get(id);
      if (ref) include(ref, `${source} · optional`);
      else result.issues.push(`${source} does not offer ${title(id)} as an extra. Review the selection.`);
    }
  }

  // Keep conflicting and missing pins visible for review. Never collapse a
  // version mismatch into a choice of which project wins a target.
  const first = new Map();
  const manifests = [];
  // Show HUD and palette bases before their dependents.
  const ordered = [...pins.values()].sort((a, b) => {
    const layer = Number(needsBase(a.manifest)) - Number(needsBase(b.manifest));
    if (layer) return layer;
    if (a.project !== b.project) return a.project < b.project ? -1 : 1;
    return compareVersions(a.version, b.version);
  });
  for (const { project, version, manifest, paths } of ordered) {
    result.items.push({ project, version });
    (result.providers[project] ??= []).push(...paths);
    if (!manifest) result.issues.push(`${paths[0]} is unavailable. Choose a different release or remove its source.`);
    else manifests.push(manifest);
    if (first.has(project)) {
      result.issues.push(`${title(project)} needs one version. ${first.get(project)} conflicts with ${paths[0]}.`);
    } else {
      first.set(project, paths[0]);
    }
  }
  return { manifests, roots };
}

// A stale choice needs review even when only one candidate remains.
function chooseOne(target, candidates, winner, result) {
  const selected = winner
    ? candidates.find(row => row.id === winner)
    : candidates.length === 1 ? candidates[0] : null;
  if (!selected) result.conflicts.push({ target, options: candidates.map(row => row.id) });
  return selected;
}

function choosePainting(catalog, manifests, winner, result) {
  const paintings = manifests.filter(row => row.capability === PAINTING);
  if (!paintings.length) {
    if (winner)
      result.issues.push(`The saved painting (${winner}) is no longer in this profile. Clear the choice or add the painting again.`);
    return;
  }
  const selected = chooseOne('painting', paintings, winner, result);
  if (!selected) return;
  const title = catalog.projects.find(project => project.id === selected.id)?.title ?? selected.id;
  for (const row of paintings) {
    if (row !== selected)
      result.providers[row.id].push(`Inactive while ${title} ${selected.version} is selected for this frame.`);
  }
  return selected;
}

// Compare the complete effect, including its dependency. Two matching
// font settings on different HUD projects may enable different features.
function chooseTypography(manifests, winner, result) {
  const rows = manifests.filter(row => row.capability === TYPOGRAPHY);
  if (!rows.length) {
    if (winner) result.issues.push('The saved text size is missing. Clear its choice or restore that project.');
    return [];
  }
  const same = (a, b) => a.step === b.step && a.overflow === b.overflow &&
    Object.entries(a.requires).every(([id, v]) => b.requires[id] === v);
  if (!winner && rows.every(row => same(rows[0], row))) return rows;
  const selected = chooseOne(VITALS_TEXT, rows, winner, result);
  if (!selected) return [];
  return rows.filter(row => {
    if (same(selected, row)) return true;
    result.providers[row.id].push(`Inactive while ${selected.id} sets the health and action text size.`);
    return false;
  });
}

function choosePalette(manifests, winners, result) {
  const palettes = manifests.filter(row => row.capability === PALETTE);
  if (!palettes.length) {
    if (winners.palette || winners['ground.Highlight'] || winners['space.Highlight'])
      result.issues.push('This profile has saved color choices but no palette. Clear the choices or add the palette again.');
    return;
  }
  const active = chooseOne('palette', palettes, winners.palette, result);
  if (!active) return;

  const { id, version, key, label, ground, space } = active;
  const palette = { key, label, ground: { ...ground }, space: { ...space } };
  const effective = [{ project: id, version }];
  const accents = [];
  for (const row of manifests) {
    if (row.id === id) continue;
    if (row.capability === ACCENT && row.requires[id] === version) accents.push(row);
    else result.providers[row.id].push(`Inactive while ${label} ${version} is selected.`);
  }

  for (const scene of ['ground', 'space']) {
    const target = `${scene}.Highlight`;
    const choices = accents.filter(row => row.scene === scene && row.field === 'Highlight');
    // The palette's own ID means "keep its original color". A saved choice
    // for a different palette must be reviewed even if only one accent fits.
    const winner = winners[target] ?? (choices.length === 1 ? choices[0].id : undefined);
    if (!winner && !choices.length) continue;
    const selected = choices.find(row => row.id === winner);
    if (winner !== id && !selected) {
      result.conflicts.push({ target, options: [id, ...choices.map(row => row.id)] });
      continue;
    }
    if (selected) {
      palette[scene].Highlight = selected.color;
      effective.push({ project: selected.id, version: selected.version });
    }
    for (const row of choices) {
      if (row !== selected) result.providers[row.id].push(`Inactive for the ${scene} highlight.`);
    }
  }
  return { palette, effective };
}

/** Resolve a profile without changing any pins, collections or source data. */
export function resolveProfile(catalog, profile) {
  const result = {
    items: [], active: [], palette: null, painting: null, hud: [], typography: null, effects: [],
    conflicts: [], issues: [], providers: {},
  };
  try {
    validateProfile(profile);
  } catch (error) {
    result.issues.push(error.message);
    return result;
  }
  const { manifests, roots } = collectPins(catalog, profile, result);
  if (result.issues.length) return result;

  const colors = manifests.filter(row => row.capability === PALETTE || row.capability === ACCENT);
  const look = choosePalette(colors, profile.winners, result);
  const painting = choosePainting(catalog, manifests, profile.winners.painting, result);
  const styles = chooseTypography(manifests, profile.winners[VITALS_TEXT], result);
  const effects = resolveEffects(manifests, profile.winners, result);
  // Report independent decisions together. Only expose a complete setup.
  if (result.issues.length || result.conflicts.length) return result;
  if (look) {
    result.palette = look.palette;
    result.active = look.effective;
  }
  if (painting) {
    result.painting = { targetId: painting.targetId, bc1: painting.bc1 };
    result.active.push({ project: painting.id, version: painting.version });
  }

  // Keep each contributing release in the shared setup, even when two HUD
  // projects enable the same feature. The client enables that feature once.
  // Dropping a text choice also drops its private dependency. An explicit
  // selection or a still-active style keeps the same HUD enabled.
  if (styles.length) {
    const { target, step, overflow } = styles[0];
    result.typography = { target, step, overflow };
    for (const row of styles) roots.add(Object.keys(row.requires)[0]);
  }
  const features = new Set();
  for (const row of manifests) {
    if (row.capability !== HUD) continue;
    if (!roots.has(row.id)) {
      result.providers[row.id].push('Inactive because only an unselected text size requires this HUD.');
      continue;
    }
    result.active.push({ project: row.id, version: row.version });
    for (const feature of row.features) features.add(feature);
  }
  for (const { id, version } of styles) result.active.push({ project: id, version });
  result.effects = effects;
  for (const row of effects) result.active.push(...row.contributors);
  result.hud = [...features].sort();
  return result;
}
