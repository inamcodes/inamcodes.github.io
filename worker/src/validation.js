'use strict';

/*
 * Content validation for the portfolio Worker.
 *
 * This module is intentionally dependency-free so it can run in Workers and in
 * Node's built-in test runner. It rejects malformed JSON shapes, unsafe HTML or
 * JavaScript strings, invalid URLs and duplicate IDs before anything is written
 * to GitHub.
 */

export const DEFAULT_ALLOWED_FILES = Object.freeze([
  'profile.json',
  'socials.json',
  'projects.json',
  'education.json',
  'experience.json',
  'volunteering.json',
  'skills.json',
  'certifications.json',
  'achievements.json'
]);

export const MAX_CONTENT_BYTES = 512 * 1024;
export const MAX_DEPTH = 24;
export const MAX_NODES = 50000;

export class ValidationError extends Error {
  constructor(message, code = 'invalid_content', status = 400) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
    this.status = status;
  }
}

/* -------------------------------------------------------------------------- */
/*  Small primitives                                                           */
/* -------------------------------------------------------------------------- */

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message, code = 'invalid_content', status = 400) {
  throw new ValidationError(message, code, status);
}

function assertObject(value, path) {
  if (!isPlainObject(value)) fail(`${path} must be an object.`);
}

function assertArray(value, path, { max = 200 } = {}) {
  if (!Array.isArray(value)) fail(`${path} must be an array.`);
  if (value.length > max) fail(`${path} has too many entries (max ${max}).`);
}

function assertString(value, path, { required = false, max = 5000 } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(`${path} is required.`);
    return;
  }

  if (typeof value !== 'string') fail(`${path} must be a string.`);
  if (required && !value.trim()) fail(`${path} is required.`);
  if (value.length > max) fail(`${path} is too long (max ${max} characters).`);
  if (value.includes('\u0000')) fail(`${path} contains an invalid character.`);
}

function assertBoolean(value, path, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(`${path} is required.`);
    return;
  }
  if (typeof value !== 'boolean') fail(`${path} must be true or false.`);
}

const UNSAFE_PATTERNS = [
  /<\s*script\b/i,
  /<\s*\/\s*script\s*>/i,
  /<\s*iframe\b/i,
  /<\s*object\b/i,
  /<\s*embed\b/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /\bon(?:error|load|click|mouseover|focus|submit|change|input)\s*=/i
];

function assertSafeString(value, path) {
  for (const pattern of UNSAFE_PATTERNS) {
    if (pattern.test(value)) {
      fail(`${path} contains unsafe HTML or JavaScript.`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  URLs and emails                                                            */
/* -------------------------------------------------------------------------- */

export function isSafeUrl(value, { allowAsset = true, allowEmpty = true } = {}) {
  if (typeof value !== 'string') return false;
  const raw = value.trim();
  if (!raw) return allowEmpty;

  if (allowAsset && /^assets\/[A-Za-z0-9._/-]+$/.test(raw) && !raw.includes('..')) {
    return true;
  }

  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function assertUrl(value, path, { required = false, allowAsset = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(`${path} is required.`);
    return;
  }

  if (typeof value !== 'string') fail(`${path} must be a URL string.`);
  if (!isSafeUrl(value, { allowAsset, allowEmpty: !required })) {
    fail(`${path} must be an http(s) URL or an assets/ path.`);
  }
}

export function isEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/* -------------------------------------------------------------------------- */
/*  Deep safety scan                                                           */
/* -------------------------------------------------------------------------- */

function assertSafeDeep(value, path = '$', depth = 0, counter = { nodes: 0 }) {
  counter.nodes += 1;
  if (counter.nodes > MAX_NODES) fail('Content has too many values.');
  if (depth > MAX_DEPTH) fail('Content is nested too deeply.');

  if (value === null || typeof value === 'boolean' || typeof value === 'number') return;
  if (typeof value === 'string') {
    if (value.length > 20000) fail(`${path} is too long.`);
    if (value.includes('\u0000')) fail(`${path} contains an invalid character.`);
    assertSafeString(value, path);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSafeDeep(entry, `${path}[${index}]`, depth + 1, counter));
    return;
  }

  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        fail(`${path} contains a forbidden key.`);
      }
      assertSafeDeep(entry, `${path}.${key}`, depth + 1, counter);
    }
    return;
  }

  fail(`${path} contains an unsupported value.`);
}

/* -------------------------------------------------------------------------- */
/*  Reusable shape validators                                                  */
/* -------------------------------------------------------------------------- */

function assertId(value, path) {
  assertString(value, path, { required: true, max: 120 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    fail(`${path} must use letters, numbers, dots, underscores or dashes.`);
  }
}

function assertUniqueIds(items, path) {
  const seen = new Set();
  items.forEach((item, index) => {
    if (!isPlainObject(item)) fail(`${path}[${index}] must be an object.`);
    assertId(item.id, `${path}[${index}].id`);
    if (seen.has(item.id)) fail(`${path} contains duplicate id “${item.id}”.`);
    seen.add(item.id);
  });
}

function assertIcon(icon, path, { allowNull = true } = {}) {
  if (icon === undefined || icon === null) {
    if (allowNull) return;
    fail(`${path} is required.`);
  }

  assertObject(icon, path);
  assertString(icon.type, `${path}.type`, { required: true, max: 40 });

  const allowedTypes = ['ionicon', 'fontawesome', 'image'];
  if (!allowedTypes.includes(icon.type)) {
    fail(`${path}.type must be one of: ${allowedTypes.join(', ')}.`);
  }

  assertString(icon.value, `${path}.value`, { required: true, max: 300 });

  if (icon.type === 'ionicon' && !/^[a-z0-9-]+$/.test(icon.value)) {
    fail(`${path}.value is not a valid Ionicon name.`);
  }

  if (icon.type === 'fontawesome' && !/^(fa-solid|fa-brands|fa-regular)(\s+fa-[a-z0-9-]+)+$/.test(icon.value)) {
    fail(`${path}.value is not a valid Font Awesome class list.`);
  }

  if (icon.type === 'image') {
    assertUrl(icon.value, `${path}.value`, { required: true, allowAsset: true });
  }
}

function assertStringArray(value, path, { max = 100, itemMax = 120 } = {}) {
  if (value === undefined || value === null) return;
  assertArray(value, path, { max });
  value.forEach((entry, index) => {
    assertString(entry, `${path}[${index}]`, { required: true, max: itemMax });
  });
}

/* -------------------------------------------------------------------------- */
/*  File-specific validators                                                   */
/* -------------------------------------------------------------------------- */

function validateProfile(content) {
  assertString(content.name, '$.name', { required: true, max: 120 });
  assertString(content.shortName, '$.shortName', { max: 120 });
  assertString(content.headline, '$.headline', { required: true, max: 200 });
  assertUrl(content.avatar, '$.avatar', { allowAsset: true });
  assertString(content.avatarAlt, '$.avatarAlt', { max: 200 });
  assertUrl(content.cvUrl, '$.cvUrl', { allowAsset: true });
  assertUrl(content.mapEmbedUrl, '$.mapEmbedUrl', { allowAsset: false });
  assertUrl(content.contactFormEndpoint, '$.contactFormEndpoint', { allowAsset: false });

  assertObject(content.contact, '$.contact');
  assertString(content.contact.email, '$.contact.email', { required: true, max: 320 });
  if (!isEmail(content.contact.email)) fail('$.contact.email must be a valid email address.');
  assertString(content.contact.phone, '$.contact.phone', { max: 80 });
  assertString(content.contact.phoneHref, '$.contact.phoneHref', { max: 80 });
  assertUrl(content.contact.linkedin, '$.contact.linkedin', { allowAsset: false });
  assertString(content.contact.linkedinLabel, '$.contact.linkedinLabel', { max: 200 });
  assertString(content.contact.location, '$.contact.location', { max: 200 });

  assertObject(content.about, '$.about');
  assertString(content.about.title, '$.about.title', { required: true, max: 120 });
  assertArray(content.about.paragraphs, '$.about.paragraphs', { max: 50 });
  content.about.paragraphs.forEach((paragraph, index) => {
    assertString(paragraph, `$.about.paragraphs[${index}]`, { required: true, max: 10000 });
  });

  if (content.services !== undefined) {
    assertArray(content.services, '$.services', { max: 30 });
    assertUniqueIds(content.services, '$.services');

    content.services.forEach((service, index) => {
      const path = `$.services[${index}]`;
      assertString(service.title, `${path}.title`, { required: true, max: 160 });
      assertUrl(service.icon, `${path}.icon`, { allowAsset: true });
      assertString(service.iconAlt, `${path}.iconAlt`, { max: 200 });
      assertString(service.description, `${path}.description`, { max: 5000 });
      assertString(service.note, `${path}.note`, { max: 300 });

      if (service.items !== undefined) {
        assertArray(service.items, `${path}.items`, { max: 40 });
        assertUniqueIds(service.items, `${path}.items`);
        service.items.forEach((item, itemIndex) => {
          const itemPath = `${path}.items[${itemIndex}]`;
          assertString(item.label, `${itemPath}.label`, { required: true, max: 120 });
          assertUrl(item.icon, `${itemPath}.icon`, { allowAsset: true });
          assertUrl(item.url, `${itemPath}.url`, { allowAsset: false });
          assertBoolean(item.lightBackground, `${itemPath}.lightBackground`);
        });
      }
    });
  }
}

function validateSocials(content) {
  assertArray(content.items, '$.items', { max: 50 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.label, `${path}.label`, { required: true, max: 120 });
    assertUrl(item.url, `${path}.url`, { required: true, allowAsset: false });
    assertString(item.icon, `${path}.icon`, { max: 40 });
  });
}

function validateProjects(content) {
  assertArray(content.categories, '$.categories', { max: 60 });
  assertUniqueIds(content.categories, '$.categories');

  const categoryIds = new Set();
  content.categories.forEach((category, index) => {
    const path = `$.categories[${index}]`;
    assertString(category.label, `${path}.label`, { required: true, max: 120 });
    categoryIds.add(category.id);
  });

  assertArray(content.items, '$.items', { max: 200 });
  assertUniqueIds(content.items, '$.items');

  if (content.items.length && !content.categories.length) {
    fail('$.categories must contain at least one category when projects exist.');
  }

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.title, `${path}.title`, { required: true, max: 200 });
    assertString(item.description, `${path}.description`, { required: true, max: 5000 });
    assertString(item.category, `${path}.category`, { required: true, max: 120 });
    if (!categoryIds.has(item.category)) {
      fail(`${path}.category must reference an existing category id.`);
    }
    assertUrl(item.image, `${path}.image`, { required: true, allowAsset: true });
    assertString(item.imageAlt, `${path}.imageAlt`, { max: 300 });
    assertStringArray(item.technologies, `${path}.technologies`, { max: 50, itemMax: 80 });

    assertObject(item.links, `${path}.links`);
    assertUrl(item.links.live, `${path}.links.live`, { allowAsset: false });
    assertUrl(item.links.github, `${path}.links.github`, { allowAsset: false });

    assertBoolean(item.featured, `${path}.featured`, { required: true });
  });
}

function validateEducation(content) {
  assertArray(content.items, '$.items', { max: 100 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.degree, `${path}.degree`, { required: true, max: 300 });
    assertString(item.institution, `${path}.institution`, { required: true, max: 1000 });
    assertString(item.period, `${path}.period`, { required: true, max: 120 });
    assertUrl(item.logo, `${path}.logo`, { allowAsset: true });
    assertString(item.logoAlt, `${path}.logoAlt`, { max: 200 });
    assertUrl(item.url, `${path}.url`, { allowAsset: false });
  });
}

function validateExperience(content) {
  assertArray(content.items, '$.items', { max: 100 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.title, `${path}.title`, { required: true, max: 200 });
    assertString(item.company, `${path}.company`, { required: true, max: 200 });
    assertString(item.period, `${path}.period`, { required: true, max: 120 });
    assertString(item.description, `${path}.description`, { required: true, max: 5000 });
    assertUrl(item.logo, `${path}.logo`, { allowAsset: true });
    assertString(item.logoAlt, `${path}.logoAlt`, { max: 200 });
    assertUrl(item.url, `${path}.url`, { allowAsset: false });
    assertStringArray(item.technologies, `${path}.technologies`, { max: 50, itemMax: 80 });
  });
}

function validateVolunteering(content) {
  assertArray(content.items, '$.items', { max: 100 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.organization, `${path}.organization`, { required: true, max: 300 });
    assertUrl(item.logo, `${path}.logo`, { allowAsset: true });
    assertString(item.logoAlt, `${path}.logoAlt`, { max: 200 });
    assertString(item.timeline, `${path}.timeline`, { required: true, max: 120 });
    assertString(item.location, `${path}.location`, { max: 200 });

    assertArray(item.positions, `${path}.positions`, { max: 30 });
    assertUniqueIds(item.positions, `${path}.positions`);
    item.positions.forEach((position, positionIndex) => {
      const positionPath = `${path}.positions[${positionIndex}]`;
      assertString(position.title, `${positionPath}.title`, { required: true, max: 200 });
      assertString(position.period, `${positionPath}.period`, { required: true, max: 120 });
      assertString(position.description, `${positionPath}.description`, { max: 5000 });
    });

    assertArray(item.links, `${path}.links`, { max: 20 });
    item.links.forEach((link, linkIndex) => {
      const linkPath = `${path}.links[${linkIndex}]`;
      assertString(link.label, `${linkPath}.label`, { required: true, max: 120 });
      assertUrl(link.url, `${linkPath}.url`, { required: true, allowAsset: false });
      assertString(link.icon, `${linkPath}.icon`, { max: 40 });
    });
  });
}

function validateSkills(content) {
  assertArray(content.categories, '$.categories', { max: 60 });
  assertUniqueIds(content.categories, '$.categories');

  content.categories.forEach((category, index) => {
    const path = `$.categories[${index}]`;
    assertString(category.title, `${path}.title`, { required: true, max: 160 });
    assertIcon(category.icon, `${path}.icon`, { allowNull: true });

    assertArray(category.items, `${path}.items`, { max: 80 });
    category.items.forEach((item, itemIndex) => {
      const itemPath = `${path}.items[${itemIndex}]`;
      assertString(item.name, `${itemPath}.name`, { required: true, max: 120 });
      assertIcon(item.icon, `${itemPath}.icon`, { allowNull: true });
    });
  });
}

function validateCertifications(content) {
  assertArray(content.items, '$.items', { max: 100 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.title, `${path}.title`, { required: true, max: 300 });
    assertString(item.issuer, `${path}.issuer`, { max: 200 });
    assertString(item.date, `${path}.date`, { max: 80 });
    assertString(item.description, `${path}.description`, { max: 5000 });
    assertUrl(item.url, `${path}.url`, { allowAsset: false });
    assertUrl(item.logo, `${path}.logo`, { allowAsset: true });
    assertString(item.logoAlt, `${path}.logoAlt`, { max: 200 });
  });
}

function validateAchievements(content) {
  assertArray(content.items, '$.items', { max: 100 });
  assertUniqueIds(content.items, '$.items');

  content.items.forEach((item, index) => {
    const path = `$.items[${index}]`;
    assertString(item.title, `${path}.title`, { required: true, max: 300 });
    assertString(item.date, `${path}.date`, { max: 80 });
    assertString(item.description, `${path}.description`, { max: 5000 });
  });
}

const VALIDATORS = {
  'profile.json': validateProfile,
  'socials.json': validateSocials,
  'projects.json': validateProjects,
  'education.json': validateEducation,
  'experience.json': validateExperience,
  'volunteering.json': validateVolunteering,
  'skills.json': validateSkills,
  'certifications.json': validateCertifications,
  'achievements.json': validateAchievements
};

/* -------------------------------------------------------------------------- */
/*  Public entry point                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Validate a parsed JSON content object for a data file.
 *
 * @param {string} file - e.g. "projects.json"
 * @param {unknown} content - parsed JSON value
 * @returns {true} returns true when valid
 * @throws {ValidationError}
 */
export function validateContent(file, content) {
  if (typeof file !== 'string' || !/^[a-z0-9-]+\.json$/.test(file)) {
    fail('Invalid content filename.', 'invalid_file', 400);
  }

  if (!isPlainObject(content)) {
    fail('Content must be a JSON object.', 'invalid_content', 400);
  }

  assertSafeDeep(content);

  if (content.updatedAt !== undefined) {
    assertString(content.updatedAt, '$.updatedAt', { required: true, max: 40 });
    if (Number.isNaN(new Date(content.updatedAt).getTime())) {
      fail('$.updatedAt must be a valid date string.');
    }
  }

  const validator = VALIDATORS[file];
  if (validator) validator(content);

  return true;
}

/**
 * Parse the comma-separated ALLOWED_FILES environment variable.
 * Falls back to the default list when the value is empty.
 *
 * @param {string | undefined | null} value
 * @returns {string[]}
 */
export function parseAllowedFiles(value) {
  const entries = String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const files = entries.length ? entries : [...DEFAULT_ALLOWED_FILES];
  const unique = [];

  for (const file of files) {
    if (!/^[a-z0-9-]+\.json$/.test(file)) {
      fail(`ALLOWED_FILES contains an invalid filename: ${file}`, 'server_misconfigured', 500);
    }
    if (!unique.includes(file)) unique.push(file);
  }

  return unique;
}
