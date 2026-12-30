import { compareVersions, validateProfile } from './model.mjs';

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

  function include({ project, version }, source, dependency = false) {
    const key = `${project}@${version}`;
    if (!pins.has(key)) {
      const release = projects.get(project)?.releases.find(row => row.manifest.version === version);
      pins.set(key, { project, version, manifest: release?.manifest, paths: [] });
    }
    const { manifest, paths } = pins.get(key);
    const path = `${source} → ${dependency ? 'requires ' : ''}${title(project)} ${version}`;
    paths.push(path);

    // The only dependency edge in v1 is an accent's exact palette release.
    // Keep each route to a shared palette, including independent pins.
    if (dependency) {
      if (manifest && manifest.capability !== PALETTE)
        result.issues.push(`${path} needs a palette release.`);
    } else if (manifest?.capability === ACCENT) {
      for (const [project, version] of Object.entries(manifest.requires))
        include({ project, version }, path, true);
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
  // In this two-level graph all palettes can precede all accents.
  const ordered = [...pins.values()].sort((a, b) => {
    const layer = Number(a.manifest?.capability === ACCENT) - Number(b.manifest?.capability === ACCENT);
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
  return manifests;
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
    items: [], active: [], palette: null, painting: null, hud: [],
    conflicts: [], issues: [], providers: {},
  };
  try {
    validateProfile(profile);
  } catch (error) {
    result.issues.push(error.message);
    return result;
  }
  const manifests = collectPins(catalog, profile, result);
  if (result.issues.length) return result;

  const colors = manifests.filter(row => row.capability === PALETTE || row.capability === ACCENT);
  const look = choosePalette(colors, profile.winners, result);
  const painting = choosePainting(catalog, manifests, profile.winners.painting, result);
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
  const features = new Set();
  for (const row of manifests) {
    if (row.capability !== HUD) continue;
    result.active.push({ project: row.id, version: row.version });
    for (const feature of row.features) features.add(feature);
  }
  result.hud = [...features].sort();
  return result;
}
