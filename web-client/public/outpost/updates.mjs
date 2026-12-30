import { compareVersions, validateProfile } from './model.mjs';

// The catalog is validated on ingestion. Publication order does not determine
// the highest version, and dependency pins belong to the release declaring them.
function latestReleases(catalog) {
  return new Map(catalog.projects.map(project => [
    project.id,
    project.releases.reduce((best, release) =>
      compareVersions(release.manifest.version, best.manifest.version) > 0 ? release : best)
  ]));
}

function latestRevisions(catalog) {
  return new Map(catalog.collections.map(collection => [
    collection.id,
    collection.revisions.reduce((best, revision) => revision.revision > best.revision ? revision : best)
  ]));
}

function unseen(entries, seen) {
  const known = new Set(seen);
  return entries.filter(entry => !known.has(entry.id)).map(entry => entry.id);
}

export function selectedMembers(revision, choices) {
  return revision ? [
    ...revision.required,
    ...revision.optional.filter(ref => choices.includes(ref.project))
  ] : [];
}

export function emptySelection(revision, choices) {
  return !!revision && !revision.required.length && !revision.optional.some(ref => choices.includes(ref.project));
}

// An accent can bring in a palette even if it isn't listed in the collection.
// An ambiguous dependency is left for conflict review.
function selectedVersions(projects, revision, choices) {
  const versions = new Map();
  function include(id, version) {
    versions.set(id, versions.has(id) && versions.get(id) !== version ? null : version);
  }
  for (const { project, version } of selectedMembers(revision, choices)) {
    include(project, version);
    const release = projects.get(project)?.releases.find(row => row.manifest.version === version);
    for (const [id, pin] of Object.entries(release?.manifest.requires ?? {})) include(id, pin);
  }
  return versions;
}

// An independently pinned copy of a member is still a separate decision.
// Group its matching change under the revision, then offer a joint review.
export function sharedUpdates(projects, profile, selection, previous, next) {
  if (!profile.items.length || !previous) return [];
  const before = selectedVersions(projects, previous, selection.choices);
  const after = selectedVersions(projects, next, selection.choices);
  const changes = [];
  for (const { project, version } of profile.items) {
    const to = after.get(project);
    if (before.get(project) === version && to && compareVersions(to, version) > 0) {
      changes.push({ kind: 'mod', id: project, from: version, to });
    }
  }
  return changes;
}

export function checkUpdates({ catalog, profiles = [], seen = {}, clientVersion }) {
  const latestMods = latestReleases(catalog);
  const latestCollections = latestRevisions(catalog);
  const projects = new Map(catalog.projects.map(entry => [entry.id, entry]));
  const collectionsById = new Map(catalog.collections.map(entry => [entry.id, entry]));
  const mods = [];
  const collections = [];
  for (const profile of profiles) {
    const grouped = new Set();
    for (const selection of profile.collections) {
      const { id, revision: from } = selection;
      const next = latestCollections.get(id);
      if (!next || next.revision <= from) continue;
      collections.push({ id, from, to: next.revision, profileId: profile.id, notes: next.notes });
      const previous = collectionsById.get(id).revisions.find(entry => entry.revision === from);
      for (const change of sharedUpdates(projects, profile, selection, previous, next)) {
        if (latestMods.get(change.id)?.manifest.version === change.to) grouped.add(change.id);
      }
    }
    for (const { project: id, version: from } of profile.items) {
      const next = latestMods.get(id);
      if (!next || grouped.has(id) || compareVersions(next.manifest.version, from) <= 0) continue;
      mods.push({ id, from, to: next.manifest.version, profileId: profile.id, notes: next.notes });
    }
  }
  return {
    client: clientVersion && compareVersions(catalog.client.version, clientVersion) > 0
      ? { ...catalog.client } : null,
    mods,
    collections,
    newMods: unseen(catalog.projects, seen.projects),
    newCollections: unseen(catalog.collections, seen.collections)
  };
}

// Return a detached draft for review. A missing old pin can have a successor,
// but a missing target, downgrade, or new subscription is never an update.
export function updatedProfile(catalog, profile, { kind, id, to }) {
  const draft = structuredClone(profile);
  if (kind === 'mod') {
    const pin = draft.items.find(ref => ref.project === id);
    if (!pin) throw new Error(`${id} is not an independent mod in this profile.`);
    const project = catalog.projects.find(entry => entry.id === id);
    if (!project?.releases.some(release => release.manifest.version === to)) {
      throw new Error(`${id} ${to} is unavailable in this catalog.`);
    }
    if (compareVersions(to, pin.version) <= 0) throw new Error('Choose a newer release.');
    pin.version = to;
  } else if (kind === 'collection') {
    const pin = draft.collections.find(entry => entry.id === id);
    if (!pin) throw new Error(`${id} is not in this profile.`);
    const collection = catalog.collections.find(entry => entry.id === id);
    const next = collection?.revisions.find(entry => entry.revision === to);
    if (!next) throw new Error(`${id} revision ${to} is unavailable in this catalog.`);
    if (to <= pin.revision) throw new Error('Choose a newer revision.');
    pin.revision = to;
    pin.choices = pin.choices.filter(choice => next.optional.some(ref => ref.project === choice));
  } else {
    throw new Error('Choose a mod or collection update.');
  }
  return validateProfile(draft);
}
