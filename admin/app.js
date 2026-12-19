'use strict';

/* -------------------------------------------------------------------------- */
/*  Configuration and state                                                    */
/* -------------------------------------------------------------------------- */

const CONFIG = window.PORTFOLIO_ADMIN_CONFIG || {};
const API_BASE = String(CONFIG.apiBase || '').replace(/\/+$/, '');
const PUBLIC_SITE_URL = String(CONFIG.publicSiteUrl || 'https://inamcodes.github.io/');

const TOKEN_KEY = 'portfolio-cms-token';
const SAME_ORIGIN_API = !API_BASE || API_BASE === window.location.origin;

function readStoredToken() {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) || '';
  } catch (_) {
    return '';
  }
}

function storeToken(token) {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch (_) {
    /* storage unavailable */
  }
}

function captureTokenFromUrl() {
  const match = /(?:^#|&)cms_token=([^&]+)/.exec(window.location.hash || '');
  if (!match) return;
  try {
    storeToken(decodeURIComponent(match[1]));
  } catch (_) {
    /* ignore malformed token */
  }
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

captureTokenFromUrl();

function loginUrl() {
  const base = `${API_BASE}/auth/github/start`;
  if (SAME_ORIGIN_API && !API_BASE) return base;
  return `${base}?return=${encodeURIComponent(`${window.location.origin}/admin/`)}`;
}

const FILES = {
  profile: 'profile.json',
  socials: 'socials.json',
  projects: 'projects.json',
  education: 'education.json',
  experience: 'experience.json',
  volunteering: 'volunteering.json',
  skills: 'skills.json',
  certifications: 'certifications.json',
  achievements: 'achievements.json'
};

const FILE_LABELS = {
  profile: 'Profile',
  socials: 'Social links',
  projects: 'Projects',
  education: 'Education',
  experience: 'Experience',
  volunteering: 'Volunteering',
  skills: 'Skills',
  certifications: 'Certifications',
  achievements: 'Achievements'
};

const VIEW_TITLES = {
  overview: 'Overview',
  profile: 'Profile',
  projects: 'Projects',
  experience: 'Experience',
  education: 'Education',
  volunteering: 'Volunteering',
  skills: 'Skills',
  certifications: 'Certifications',
  achievements: 'Achievements',
  socials: 'Social links'
};

const DEFAULTS = {
  profile: {
    name: '',
    shortName: '',
    headline: '',
    avatar: '',
    avatarAlt: '',
    cvUrl: '',
    contact: {
      email: '',
      phone: '',
      phoneHref: '',
      linkedin: '',
      linkedinLabel: '',
      location: ''
    },
    about: { title: 'About me', paragraphs: [] },
    services: [],
    mapEmbedUrl: '',
    contactFormEndpoint: ''
  },
  socials: { items: [] },
  projects: { categories: [], items: [] },
  education: { items: [] },
  experience: { items: [] },
  volunteering: { items: [] },
  skills: { categories: [] },
  certifications: { items: [] },
  achievements: { items: [] }
};

const ICON_OPTIONS = [
  { value: '', label: 'No icon' },
  { value: 'github', label: 'GitHub' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'x', label: 'X' },
  { value: 'huggingface', label: 'Hugging Face' },
  { value: 'chess', label: 'Chess.com' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'email', label: 'Email' },
  { value: 'website', label: 'Website' }
];

const SKILL_ICON_TYPES = [
  { value: '', label: 'No icon' },
  { value: 'ionicon', label: 'Ionicons' },
  { value: 'fontawesome', label: 'Font Awesome' },
  { value: 'image', label: 'Image' }
];

const state = {
  data: {},
  saved: {},
  shas: {},
  user: null,
  loading: true,
  error: null,
  authRequired: false,
  saving: false,
  currentView: 'overview'
};

let toastTimer = null;

/* -------------------------------------------------------------------------- */
/*  DOM helpers                                                                */
/* -------------------------------------------------------------------------- */

function $(selector, root = document) {
  return root.querySelector(selector);
}

function clear(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function clone(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;

    if (key === 'class') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = value;
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(node.style, value);
    } else if (key === 'value') {
      node.value = value;
    } else if (key === 'checked') {
      node.checked = Boolean(value);
    } else if (key === 'selected') {
      node.selected = Boolean(value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node.setAttribute(key, value === true ? '' : value);
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  return node;
}

function button(label, onClick, className = 'btn', type = 'button') {
  return el('button', { class: className, type, onclick: onClick }, label);
}

function iconButton(label, onClick, ariaLabel) {
  return el('button', {
    class: 'icon-btn',
    type: 'button',
    'aria-label': ariaLabel || label,
    title: ariaLabel || label,
    onclick: onClick
  }, label);
}

function sectionHead(title, subtitle, actions = []) {
  return el(
    'div',
    { class: 'section-head' },
    el(
      'div',
      {},
      el('h2', { text: title }),
      subtitle ? el('p', { text: subtitle }) : null
    ),
    actions.length ? el('div', { class: 'section-actions' }, ...actions) : null
  );
}

function emptyState(title, message, action) {
  return el(
    'div',
    { class: 'empty-state' },
    el('strong', { text: title }),
    el('span', { text: message }),
    action ? el('div', { class: 'form-actions' }, action) : null
  );
}

function loadingState() {
  return el(
    'div',
    { class: 'loading-state' },
    el('div', { class: 'spinner', 'aria-hidden': 'true' }),
    el('span', { text: 'Loading content from the Worker…' })
  );
}

/* -------------------------------------------------------------------------- */
/*  Formatting / small utilities                                               */
/* -------------------------------------------------------------------------- */

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function makeUniqueId(base, items) {
  const used = new Set((Array.isArray(items) ? items : []).map((item) => item && item.id).filter(Boolean));
  const root = slugify(base) || 'item';
  let candidate = root;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${root}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function uniqueIdInSet(base, used) {
  const root = slugify(base) || 'item';
  let candidate = root;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${root}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

function parseTags(value) {
  return String(value || '')
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function joinTags(value) {
  return Array.isArray(value) ? value.join(', ') : '';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function previewImageSrc(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^assets\//.test(raw)) {
    try {
      return new URL(raw, PUBLIC_SITE_URL).href;
    } catch (_) {
      return '';
    }
  }
  if (/^https?:\/\//i.test(raw)) return raw;
  return '';
}

function latestUpdatedAt() {
  let latest = '';
  for (const key of Object.keys(FILES)) {
    const value = state.data[key] && state.data[key].updatedAt;
    if (value && String(value) > latest) latest = String(value);
  }
  return latest;
}

function ensureData(key) {
  if (!state.data[key]) state.data[key] = clone(DEFAULTS[key]);
  return state.data[key];
}

function ensureItems(key) {
  const data = ensureData(key);
  if (!Array.isArray(data.items)) data.items = [];
  return data;
}

function replaceInPlace(target, source) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, clone(source));
}

function restoreSaved(key) {
  const saved = state.saved[key];
  if (!saved || !state.data[key]) return;
  replaceInPlace(state.data[key], saved);
}

function markSaved(key) {
  state.saved[key] = clone(state.data[key]);
}

function fileForKey(key) {
  return FILES[key] || '';
}

/* -------------------------------------------------------------------------- */
/*  API client                                                                 */
/* -------------------------------------------------------------------------- */

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function apiRequest(path, options = {}) {
  const url = `${API_BASE}${path}`;
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';

  const token = readStoredToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(url, {
      credentials: SAME_ORIGIN_API ? 'include' : 'omit',
      ...options,
      headers
    });
  } catch (_) {
    throw new ApiError('Network error. Check your connection and the Worker URL.', 0, null);
  }

  let payload = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }
  }

  if (response.status === 401 || response.status === 403) storeToken('');

  if (!response.ok) {
    const message = payload && payload.error && payload.error.message
      ? payload.error.message
      : `Request failed (${response.status}).`;
    throw new ApiError(message, response.status, payload);
  }

  if (!payload) {
    throw new ApiError(
      'The API did not return JSON. Your sign-in session may have expired — reload the page to sign in again.',
      401,
      null
    );
  }

  return payload;
}

async function loadAll() {
  state.loading = true;
  state.error = null;
  state.authRequired = false;
  setConnection('Connecting…');
  setBanner('');
  render();

  try {
    const payload = await apiRequest('/api/content');
    if (!payload || payload.ok !== true || !payload.files) {
      throw new ApiError('The Worker returned an unexpected response.', 0, payload);
    }

    state.user = payload.user || null;
    state.data = {};
    state.saved = {};
    state.shas = {};

    for (const key of Object.keys(FILES)) {
      const file = payload.files[FILES[key]];
      if (file && file.content && typeof file.content === 'object') {
        state.data[key] = file.content;
        state.shas[key] = file.sha || '';
      } else {
        state.data[key] = clone(DEFAULTS[key]);
        state.shas[key] = '';
      }
      markSaved(key);
    }

    state.loading = false;
    setConnection('Connected', 'connected');
    updateSignedIn();

    setBanner('');
    render();
  } catch (error) {
    state.loading = false;
    state.error = error;

    if (error.status === 401 || error.status === 403) {
      state.user = null;
      state.data = {};
      state.saved = {};
      state.shas = {};
      state.authRequired = true;
      setConnection('Signed out');
      setBanner('');
      updateSignedIn();
    } else if (error.status === 404 && !API_BASE) {
      setConnection('Connection error', 'error');
      setBanner(
        'The API was not found at this origin. If this dashboard is hosted on GitHub Pages, set apiBase in admin/config.js to your Cloudflare Worker URL.',
        'error'
      );
    } else {
      setConnection('Connection error', 'error');
      setBanner(error.message || 'Could not load content from the Worker.', 'error');
    }

    render();
  }
}

async function saveFile(key, successMessage) {
  if (state.saving) return false;

  const file = fileForKey(key);
  const content = state.data[key];
  if (!file || !content) {
    toast('Nothing to save for this section.', 'error');
    return false;
  }

  state.saving = true;

  try {
    const payload = await apiRequest(`/api/content/${file}`, {
      method: 'PUT',
      body: JSON.stringify({
        content,
        baseSha: state.shas[key] || null
      })
    });

    if (!payload || payload.ok !== true) {
      throw new ApiError('The Worker returned an unexpected response.', 0, payload);
    }

    state.shas[key] = payload.sha || state.shas[key];
    content.updatedAt = payload.updatedAt || new Date().toISOString();
    markSaved(key);
    setBanner('');
    toast(successMessage || `${FILE_LABELS[key]} saved.`, 'success');
    render();
    return true;
  } catch (error) {
    if (error.status === 409 && error.payload && error.payload.current) {
      const reload = await confirmAction(
        'This file changed on GitHub since you loaded it. Reload the latest version? Your current unsaved change will be discarded.',
        'Reload latest'
      );

      if (reload) {
        replaceInPlace(state.data[key], error.payload.current.content);
        state.shas[key] = error.payload.current.sha || '';
        markSaved(key);
        render();
        toast('Loaded the latest version from GitHub.', 'success');
      } else {
        restoreSaved(key);
      }
      return false;
    }

    restoreSaved(key);
    handleError(error);
    return false;
  } finally {
    state.saving = false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Feedback                                                                   */
/* -------------------------------------------------------------------------- */

function setConnection(label, status = '') {
  const connection = $('#connection-status');
  if (!connection) return;
  connection.textContent = label;
  connection.className = `connection ${status}`.trim();
}

function setBanner(message, type = '', action = null) {
  const banner = $('#banner');
  if (!banner) return;

  clear(banner);

  if (!message) {
    banner.hidden = true;
    banner.className = 'banner';
    return;
  }

  banner.hidden = false;
  banner.className = `banner ${type}`.trim();
  banner.appendChild(el('span', { text: message }));
  if (action) banner.appendChild(action);
}

function showAuthBanner(message) {
  setConnection('Not authorized', 'error');
  const link = el('a', {
    href: loginUrl(),
    text: 'Sign in with GitHub'
  });
  setBanner(message || 'Your session is not authorized.', 'error', link);
}

function updateSignedIn() {
  const signedIn = $('#signed-in');
  if (signedIn) {
    signedIn.textContent = state.user && state.user.login
      ? `Signed in as @${state.user.login}`
      : 'Not signed in';
  }

  const logoutButton = $('#logout-btn');
  if (logoutButton) logoutButton.hidden = !state.user;
}

async function logout() {
  const logoutButton = $('#logout-btn');
  if (logoutButton) logoutButton.disabled = true;

  try {
    await apiRequest('/auth/logout', { method: 'POST' });
    storeToken('');
    state.user = null;
    state.data = {};
    state.saved = {};
    state.shas = {};
    state.error = null;
    state.loading = false;
    state.authRequired = true;
    setConnection('Signed out');
    setBanner('');
    updateSignedIn();
    render();
    toast('Signed out.', 'success');
  } catch (error) {
    handleError(error);
  } finally {
    if (logoutButton) logoutButton.disabled = false;
  }
}

function toast(message, type = 'success') {
  const element = $('#toast');
  if (!element) return;

  if (toastTimer) window.clearTimeout(toastTimer);

  element.textContent = message;
  element.className = `toast ${type} show`;
  toastTimer = window.setTimeout(() => {
    element.className = `toast ${type}`;
  }, 4200);
}

function handleError(error) {
  console.error(error);
  const message = error && error.message ? error.message : 'Something went wrong.';

  if (error && (error.status === 401 || error.status === 403)) {
    showAuthBanner(message);
  } else {
    setBanner(message, 'error');
  }

  toast(message, 'error');
}

/* -------------------------------------------------------------------------- */
/*  Dialog helpers                                                             */
/* -------------------------------------------------------------------------- */

function closeEditor() {
  const dialog = $('#editor-dialog');
  if (dialog && dialog.open) dialog.close();
}

function openEditor({ title, submitLabel = 'Save changes', body, onSubmit }) {
  const dialog = $('#editor-dialog');
  const form = $('#editor-form');
  const titleElement = $('#editor-title');
  const bodyElement = $('#editor-body');
  const saveButton = $('#editor-save');

  titleElement.textContent = title;
  clear(bodyElement);
  bodyElement.appendChild(body);
  saveButton.textContent = submitLabel;
  saveButton.disabled = false;

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';

    try {
      const result = await onSubmit();
      if (result !== false && dialog.open) dialog.close();
    } catch (error) {
      handleError(error);
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = submitLabel;
    }
  };

  dialog.showModal();
  const first = bodyElement.querySelector('input, textarea, select');
  if (first) window.setTimeout(() => first.focus(), 30);
}

function confirmAction(message, confirmLabel = 'Delete') {
  return new Promise((resolve) => {
    const dialog = $('#confirm-dialog');
    const messageElement = $('#confirm-message');
    const okButton = $('#confirm-ok');

    messageElement.textContent = message;
    okButton.textContent = confirmLabel;
    dialog.returnValue = '';

    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      resolve(dialog.returnValue === 'confirm');
    };

    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

/* -------------------------------------------------------------------------- */
/*  Form helpers                                                               */
/* -------------------------------------------------------------------------- */

function makeField(options) {
  const {
    name,
    label,
    value = '',
    type = 'text',
    required = false,
    placeholder = '',
    help = '',
    rows = 3,
    options: selectOptions = null
  } = options;

  let input;

  if (type === 'textarea') {
    input = el('textarea', { name, placeholder, rows, required });
    input.value = value === null || value === undefined ? '' : String(value);
  } else if (type === 'select') {
    input = el('select', { name, required });
    for (const option of selectOptions || []) {
      input.appendChild(el('option', { value: option.value }, option.label));
    }
    input.value = value === null || value === undefined ? '' : String(value);
  } else {
    input = el('input', {
      type,
      name,
      value: value === null || value === undefined ? '' : String(value),
      placeholder,
      required,
      autocomplete: 'off'
    });
  }

  const labelElement = el('label', {}, label || name);
  if (required) labelElement.appendChild(el('span', { class: 'required', text: ' *' }));

  const wrapper = el('div', { class: 'field' }, labelElement, input);
  if (help) wrapper.appendChild(el('span', { class: 'help', text: help }));
  return wrapper;
}

function makeCheckbox(label, name, checked) {
  const id = `field-${name}`;
  const input = el('input', { type: 'checkbox', name, id });
  input.checked = Boolean(checked);
  return el('div', { class: 'checkbox-field' }, input, el('label', { for: id, text: label }));
}

function wide(field) {
  field.classList.add('span-2');
  return field;
}

function formSection(title, help, ...children) {
  return el(
    'div',
    { class: 'form-section' },
    title ? el('h3', { class: 'form-section-title', text: title }) : null,
    help ? el('p', { class: 'form-section-help', text: help }) : null,
    ...children
  );
}

function getField(form, name) {
  const element = form.elements.namedItem(name);
  if (!element || typeof element.value !== 'string') return '';
  return element.value.trim();
}

function getChecked(form, name) {
  const element = form.elements.namedItem(name);
  return Boolean(element && element.checked);
}

function inputOf(field) {
  return field.querySelector('input, textarea, select');
}

async function runInlineSave(form, buttonElement, action) {
  if (!form.reportValidity()) return;

  buttonElement.disabled = true;
  const original = buttonElement.textContent;
  buttonElement.textContent = 'Saving…';

  try {
    await action();
  } finally {
    buttonElement.disabled = false;
    buttonElement.textContent = original;
  }
}

/* -------------------------------------------------------------------------- */
/*  Shell / navigation                                                         */
/* -------------------------------------------------------------------------- */

function syncShell() {
  const title = $('#view-title');
  if (title) title.textContent = VIEW_TITLES[state.currentView] || 'Overview';

  for (const link of document.querySelectorAll('[data-view]')) {
    link.classList.toggle('active', link.dataset.view === state.currentView);
  }
}

function setView(view) {
  if (!VIEW_TITLES[view]) return;
  state.currentView = view;
  const sidebar = $('#sidebar');
  if (sidebar) sidebar.classList.remove('open');
  render();
}

function render() {
  syncShell();
  const app = $('#app');
  if (!app) return;
  clear(app);

  if (state.authRequired) {
    app.appendChild(signInState());
    return;
  }

  if (state.loading) {
    app.appendChild(loadingState());
    return;
  }

  if (state.error && !Object.keys(state.data).length) {
    app.appendChild(errorState(state.error));
    return;
  }

  switch (state.currentView) {
    case 'profile':
      renderProfile();
      break;
    case 'projects':
      renderProjects();
      break;
    case 'experience':
      renderExperience();
      break;
    case 'education':
      renderEducation();
      break;
    case 'volunteering':
      renderVolunteering();
      break;
    case 'skills':
      renderSkills();
      break;
    case 'certifications':
      renderCertifications();
      break;
    case 'achievements':
      renderAchievements();
      break;
    case 'socials':
      renderSocials();
      break;
    default:
      renderOverview();
  }
}

function signInState() {
  const message = state.error && state.error.message
    ? state.error.message
    : 'Sign in with the authorized GitHub account to manage portfolio content.';

  return el(
    'div',
    { class: 'card card-pad signin-card' },
    el('p', { class: 'eyebrow', text: 'Portfolio CMS' }),
    el('h2', { text: 'Sign in with GitHub' }),
    el('p', { class: 'item-sub', text: message }),
    el(
      'div',
      { class: 'form-actions' },
      el('a', {
        class: 'btn btn-primary',
        href: loginUrl()
      }, 'Sign in with GitHub')
    )
  );
}

function errorState(error) {
  const message = error && error.message ? error.message : 'Could not load content.';
  const actions = [button('Retry', loadAll, 'btn btn-primary')];

  if (error && (error.status === 401 || error.status === 403)) {
    actions.unshift(el('a', {
      class: 'btn btn-secondary',
      href: loginUrl()
    }, 'Sign in with GitHub'));
  }

  return el(
    'div',
    { class: 'card card-pad' },
    el('h2', { text: 'Could not connect' }),
    el('p', { class: 'item-sub', text: message }),
    el('div', { class: 'form-actions' }, ...actions)
  );
}

/* -------------------------------------------------------------------------- */
/*  Overview                                                                   */
/* -------------------------------------------------------------------------- */

function statCard(label, value, detail) {
  return el(
    'div',
    { class: 'stat-card' },
    el('p', { class: 'stat-label', text: label }),
    el('p', { class: 'stat-value', text: String(value) }),
    detail ? el('p', { class: 'stat-detail', text: detail }) : null
  );
}

function renderOverview() {
  const app = $('#app');
  const projects = ensureData('projects');
  const experience = ensureData('experience');
  const skills = ensureData('skills');
  const certifications = ensureData('certifications');
  const achievements = ensureData('achievements');
  const education = ensureData('education');
  const volunteering = ensureData('volunteering');
  const socials = ensureData('socials');

  const projectCount = Array.isArray(projects.items) ? projects.items.length : 0;
  const experienceCount = Array.isArray(experience.items) ? experience.items.length : 0;
  const skillCount = Array.isArray(skills.categories)
    ? skills.categories.reduce((sum, category) => sum + (Array.isArray(category.items) ? category.items.length : 0), 0)
    : 0;
  const certificationCount = Array.isArray(certifications.items) ? certifications.items.length : 0;
  const achievementCount = Array.isArray(achievements.items) ? achievements.items.length : 0;
  const educationCount = Array.isArray(education.items) ? education.items.length : 0;
  const volunteeringCount = Array.isArray(volunteering.items) ? volunteering.items.length : 0;
  const socialCount = Array.isArray(socials.items) ? socials.items.length : 0;

  app.appendChild(el(
    'div',
    { class: 'stat-grid' },
    statCard('Projects', projectCount, `${Array.isArray(projects.categories) ? projects.categories.length : 0} categories`),
    statCard('Experiences', experienceCount, 'Work entries'),
    statCard('Skills', skillCount, `${Array.isArray(skills.categories) ? skills.categories.length : 0} categories`),
    statCard('Certifications', certificationCount, 'Resume entries')
  ));

  const overview = el('div', { class: 'overview-grid' });

  const quickActions = el(
    'div',
    { class: 'card card-pad' },
    sectionHead('Quick actions', 'Jump straight into the most common edits.'),
    el(
      'div',
      { class: 'quick-actions' },
      el('button', {
        class: 'quick-action',
        type: 'button',
        onclick: () => {
          setView('projects');
          openProjectForm(null);
        }
      }, el('strong', { text: 'Add a project' }), el('span', { text: 'Create a new project card' })),
      el('button', {
        class: 'quick-action',
        type: 'button',
        onclick: () => {
          setView('experience');
          openExperienceForm(null);
        }
      }, el('strong', { text: 'Add experience' }), el('span', { text: 'Add a work entry' })),
      el('button', {
        class: 'quick-action',
        type: 'button',
        onclick: () => setView('profile')
      }, el('strong', { text: 'Edit profile' }), el('span', { text: 'Name, headline, bio, contact' })),
      el('button', {
        class: 'quick-action',
        type: 'button',
        onclick: () => setView('socials')
      }, el('strong', { text: 'Social links' }), el('span', { text: 'Sidebar and profile links' }))
    )
  );

  const metaRows = el('div', { class: 'meta-list' });
  metaRows.appendChild(el(
    'div',
    { class: 'meta-row' },
    el('span', { text: 'Last updated' }),
    el('span', { text: formatDate(latestUpdatedAt()) })
  ));

  for (const key of Object.keys(FILES)) {
    metaRows.appendChild(el(
      'div',
      { class: 'meta-row' },
      el('span', { text: FILE_LABELS[key] }),
      el('span', { text: formatDate(state.data[key] && state.data[key].updatedAt) })
    ));
  }

  const details = el(
    'div',
    { class: 'card card-pad' },
    sectionHead('Content status', 'Each file is committed to GitHub through the Worker.'),
    metaRows,
    el('div', { class: 'form-actions' },
      el('span', { class: 'badge', text: `${educationCount} education` }),
      el('span', { class: 'badge', text: `${volunteeringCount} volunteering` }),
      el('span', { class: 'badge', text: `${achievementCount} achievements` }),
      el('span', { class: 'badge', text: `${socialCount} socials` })
    )
  );

  overview.appendChild(quickActions);
  overview.appendChild(details);
  app.appendChild(overview);
}

/* -------------------------------------------------------------------------- */
/*  Profile                                                                    */
/* -------------------------------------------------------------------------- */

function renderProfile() {
  const app = $('#app');
  const profile = ensureData('profile');
  const contact = profile.contact || {};
  const about = profile.about || {};

  app.appendChild(sectionHead(
    'Profile',
    'Edit the identity, biography and contact details shown on the public site.'
  ));

  const form = el('form', { class: 'card card-pad', novalidate: true });

  form.appendChild(formSection(
    'Identity',
    'The sidebar name, headline, avatar and CV link.',
    el(
      'div',
      { class: 'form-grid' },
      makeField({ name: 'name', label: 'Name', value: profile.name, required: true }),
      makeField({ name: 'shortName', label: 'Short name', value: profile.shortName, help: 'Used in metadata and previews.' }),
      makeField({ name: 'headline', label: 'Headline', value: profile.headline, required: true }),
      makeField({ name: 'avatar', label: 'Avatar path or URL', value: profile.avatar, help: 'Example: assets/images/inami_pfp.png' }),
      makeField({ name: 'avatarAlt', label: 'Avatar alt text', value: profile.avatarAlt }),
      makeField({ name: 'cvUrl', label: 'CV URL', type: 'url', value: profile.cvUrl, help: 'The Download CV button uses this URL.' })
    )
  ));

  form.appendChild(formSection(
    'Contact',
    'These values appear in the sidebar contact list.',
    el(
      'div',
      { class: 'form-grid' },
      makeField({ name: 'email', label: 'Email', type: 'email', value: contact.email, required: true }),
      makeField({ name: 'phone', label: 'Phone (display)', value: contact.phone }),
      makeField({ name: 'phoneHref', label: 'Phone (dial value)', value: contact.phoneHref, help: 'Digits with country code, for example +92317...' }),
      makeField({ name: 'location', label: 'Location', value: contact.location }),
      makeField({ name: 'linkedin', label: 'LinkedIn URL', type: 'url', value: contact.linkedin }),
      makeField({ name: 'linkedinLabel', label: 'LinkedIn display label', value: contact.linkedinLabel })
    )
  ));

  form.appendChild(formSection(
    'About',
    'Separate paragraphs with a blank line. Use **double asterisks** for bold text.',
    makeField({
      name: 'aboutTitle',
      label: 'About section title',
      value: about.title,
      required: true
    }),
    makeField({
      name: 'bio',
      label: 'Bio paragraphs',
      type: 'textarea',
      value: Array.isArray(about.paragraphs) ? about.paragraphs.join('\n\n') : '',
      rows: 10,
      help: 'Blank line between paragraphs. Bold text: **like this**.'
    })
  ));

  form.appendChild(formSection(
    'Advanced',
    'Map embed and contact form endpoint. Leave the existing values unless you are changing providers.',
    el(
      'div',
      { class: 'form-grid' },
      wide(makeField({ name: 'mapEmbedUrl', label: 'Google Maps embed URL', type: 'url', value: profile.mapEmbedUrl })),
      wide(makeField({ name: 'contactFormEndpoint', label: 'Contact form endpoint', type: 'url', value: profile.contactFormEndpoint }))
    )
  ));

  const saveButton = button('Save profile', null, 'btn btn-primary', 'submit');
  form.appendChild(el('div', { class: 'form-actions' }, saveButton));

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    runInlineSave(form, saveButton, async () => {
      const name = getField(form, 'name');
      const email = getField(form, 'email');

      if (!name) {
        toast('Name is required.', 'error');
        return;
      }

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        toast('Enter a valid email address.', 'error');
        return;
      }

      const paragraphs = getField(form, 'bio')
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean);

      profile.name = name;
      profile.shortName = getField(form, 'shortName');
      profile.headline = getField(form, 'headline');
      profile.avatar = getField(form, 'avatar');
      profile.avatarAlt = getField(form, 'avatarAlt');
      profile.cvUrl = getField(form, 'cvUrl');
      profile.contact = {
        ...(profile.contact || {}),
        email,
        phone: getField(form, 'phone'),
        phoneHref: getField(form, 'phoneHref'),
        linkedin: getField(form, 'linkedin'),
        linkedinLabel: getField(form, 'linkedinLabel'),
        location: getField(form, 'location')
      };
      profile.about = {
        ...(profile.about || {}),
        title: getField(form, 'aboutTitle'),
        paragraphs
      };
      profile.mapEmbedUrl = getField(form, 'mapEmbedUrl');
      profile.contactFormEndpoint = getField(form, 'contactFormEndpoint');

      await saveFile('profile', 'Profile saved.');
    });
  });

  app.appendChild(form);
  renderProfileServices(profile);
}

function renderProfileServices(profile) {
  const app = $('#app');
  if (!Array.isArray(profile.services)) profile.services = [];
  const services = profile.services;

  const addButton = button('Add learning card', () => openServiceForm(null), 'btn btn-primary');

  if (!services.length) {
    app.appendChild(el(
      'div',
      { class: 'card card-pad', style: { marginTop: '18px' } },
      sectionHead('Learning cards', 'The cards shown under “What i\'m learning” on the About page.', [addButton]),
      emptyState('No learning cards yet', 'Add a card for a topic you are exploring.')
    ));
    return;
  }

  const list = el('div', { class: 'item-list' });

  services.forEach((service, index) => {
    const src = previewImageSrc(service.icon);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });
    const itemCount = Array.isArray(service.items) ? service.items.length : 0;

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: service.title || 'Untitled card' }),
        el('p', { class: 'item-sub', text: `${service.description || ''} · ${itemCount} item${itemCount === 1 ? '' : 's'}` })
      ),
      el(
        'div',
        { class: 'item-actions' },
        orderButtons('profile', index, services.length, moveService),
        button('Edit', () => openServiceForm(index), 'btn btn-sm btn-secondary'),
        button('Delete', () => deleteService(index), 'btn btn-sm btn-danger')
      )
    ));
  });

  app.appendChild(el(
    'div',
    { class: 'card card-pad', style: { marginTop: '18px' } },
    sectionHead('Learning cards', `${services.length} cards shown on the About page.`, [addButton]),
    list
  ));
}

async function moveService(index, delta) {
  const profile = ensureData('profile');
  if (!Array.isArray(profile.services)) return;
  const target = index + delta;
  if (target < 0 || target >= profile.services.length) return;

  const current = profile.services[index];
  profile.services[index] = profile.services[target];
  profile.services[target] = current;
  await saveFile('profile', 'Learning card order updated.');
}

async function deleteService(index) {
  const profile = ensureData('profile');
  const service = Array.isArray(profile.services) ? profile.services[index] : null;
  if (!service) return;

  const confirmed = await confirmAction(`Delete “${service.title || 'this learning card'}”? This cannot be undone.`, 'Delete');
  if (!confirmed) return;

  profile.services.splice(index, 1);
  await saveFile('profile', 'Learning card deleted.');
}

function openServiceForm(index) {
  const profile = ensureData('profile');
  if (!Array.isArray(profile.services)) profile.services = [];
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { title: '', icon: '', iconAlt: '', description: '', note: '', items: [] }
    : clone(profile.services[index]);

  const itemsContainer = el('div', { class: 'repeat-list' });

  const addItem = (entry = {}) => {
    const labelInput = el('input', {
      type: 'text',
      value: entry.label || '',
      placeholder: 'Hugging Face',
      'data-field': 'label'
    });
    const iconInput = el('input', {
      type: 'text',
      value: entry.icon || '',
      placeholder: 'assets/images/huggingface-icon.svg',
      'data-field': 'icon'
    });
    const urlInput = el('input', {
      type: 'text',
      value: entry.url || '',
      placeholder: 'https://example.com/profile',
      'data-field': 'url'
    });
    const lightInput = el('input', {
      type: 'checkbox',
      'data-field': 'lightBackground'
    });
    lightInput.checked = entry.lightBackground === true;

    const row = el(
      'div',
      { class: 'repeat-row', 'data-service-item-row': '' },
      el('div', { class: 'field' }, el('label', {}, 'Label'), labelInput),
      el('div', { class: 'field' }, el('label', {}, 'Icon path or URL'), iconInput),
      button('Remove', () => row.remove(), 'btn btn-sm btn-danger repeat-remove'),
      el('div', { class: 'field span-3' }, el('label', {}, 'URL (optional)'), urlInput),
      el(
        'div',
        { class: 'span-3' },
        el(
          'label',
          { class: 'checkbox-field', style: { paddingTop: '0', minHeight: 'auto' } },
          lightInput,
          el('span', { text: 'Use a light background behind this icon' })
        )
      )
    );

    row.dataset.id = entry.id || '';
    itemsContainer.appendChild(row);
  };

  for (const entry of item.items || []) addItem(entry);

  const body = el(
    'div',
    {},
    formSection(
      'Learning card',
      'This card appears under “What i\'m learning” on the About page.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'title', label: 'Title', value: item.title, required: true }),
        makeField({ name: 'icon', label: 'Icon path or URL', value: item.icon, help: 'Example: assets/images/icon-design.svg' }),
        makeField({ name: 'iconAlt', label: 'Icon alt text', value: item.iconAlt }),
        makeField({ name: 'note', label: 'Note', value: item.note, placeholder: 'Check out my profiles below' }),
        wide(makeField({ name: 'description', label: 'Description', type: 'textarea', value: item.description, rows: 3 }))
      )
    ),
    formSection(
      'Links and icons inside the card',
      'Each item can have a label, an icon and an optional profile URL.',
      itemsContainer,
      el('div', { class: 'repeat-add' }, button('Add item', () => addItem(), 'btn btn-secondary'))
    )
  );

  openEditor({
    title: isNew ? 'Add learning card' : 'Edit learning card',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      if (!title) {
        toast('A card title is required.', 'error');
        return false;
      }

      const rows = Array.from(itemsContainer.querySelectorAll('[data-service-item-row]'));
      const usedItemIds = new Set();
      const items = [];
      let missingLabel = false;

      for (const row of rows) {
        const label = row.querySelector('[data-field="label"]').value.trim();
        const icon = row.querySelector('[data-field="icon"]').value.trim();
        const url = row.querySelector('[data-field="url"]').value.trim();
        const lightBackground = row.querySelector('[data-field="lightBackground"]').checked;

        if (!label && !icon && !url) continue;
        if (!label) {
          missingLabel = true;
          break;
        }

        let id = row.dataset.id;
        if (!id || usedItemIds.has(id)) {
          id = uniqueIdInSet(label, usedItemIds);
        } else {
          usedItemIds.add(id);
        }

        items.push({ id, label, icon, url, lightBackground });
      }

      if (missingLabel) {
        toast('Each learning card item needs a label.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(title, profile.services),
        title,
        icon: getField(form, 'icon'),
        iconAlt: getField(form, 'iconAlt'),
        description: getField(form, 'description'),
        note: getField(form, 'note'),
        items
      };

      if (isNew) profile.services.push(next);
      else profile.services[index] = next;

      return saveFile('profile', isNew ? 'Learning card added.' : 'Learning card updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Social links                                                               */
/* -------------------------------------------------------------------------- */

function renderSocials() {
  const app = $('#app');
  const data = ensureItems('socials');
  const items = data.items;

  app.appendChild(sectionHead(
    'Social links',
    `${items.length} links shown in the sidebar.`,
    [button('Add social link', () => openSocialForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No social links yet', 'Add your GitHub, LinkedIn or other profile links.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('socials', index, items.length),
      button('Edit', () => openSocialForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('socials', index, item.label), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      el('span', { class: 'badge', text: item.icon || 'link' }),
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.label }),
        el('p', { class: 'item-sub', text: item.url })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openSocialForm(index) {
  const data = ensureItems('socials');
  const item = index === null || index === undefined
    ? { label: '', url: '', icon: 'website' }
    : clone(data.items[index]);

  const body = el(
    'div',
    {},
    el(
      'div',
      { class: 'form-grid' },
      makeField({ name: 'label', label: 'Label', value: item.label, required: true }),
      makeField({
        name: 'icon',
        label: 'Icon',
        type: 'select',
        value: item.icon,
        options: ICON_OPTIONS
      }),
      wide(makeField({ name: 'url', label: 'URL', type: 'url', value: item.url, required: true }))
    )
  );

  openEditor({
    title: index === null || index === undefined ? 'Add social link' : 'Edit social link',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const label = getField(form, 'label');
      const url = getField(form, 'url');

      if (!label || !url) {
        toast('Label and URL are required.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(label, data.items),
        label,
        url,
        icon: getField(form, 'icon')
      };

      if (index === null || index === undefined) data.items.push(next);
      else data.items[index] = next;

      return saveFile('socials', index === null || index === undefined ? 'Social link added.' : 'Social link updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Generic list helpers                                                       */
/* -------------------------------------------------------------------------- */

function orderButtons(key, index, length, onMove = null) {
  const move = (delta) => (onMove ? onMove(index, delta) : moveItem(key, index, delta));
  const up = button('↑', () => move(-1), 'btn btn-sm btn-ghost');
  const down = button('↓', () => move(1), 'btn btn-sm btn-ghost');
  up.disabled = index === 0;
  down.disabled = index === length - 1;
  up.setAttribute('aria-label', 'Move up');
  down.setAttribute('aria-label', 'Move down');
  return el('div', { class: 'order-actions' }, up, down);
}

async function moveItem(key, index, delta) {
  const data = ensureItems(key);
  const target = index + delta;
  if (!Array.isArray(data.items) || target < 0 || target >= data.items.length) return;

  const current = data.items[index];
  data.items[index] = data.items[target];
  data.items[target] = current;

  await saveFile(key, 'Order updated.');
}

async function deleteItem(key, index, label) {
  const data = ensureItems(key);
  if (!Array.isArray(data.items) || !data.items[index]) return;

  const confirmed = await confirmAction(`Delete “${label}”? This cannot be undone.`, 'Delete');
  if (!confirmed) return;

  data.items.splice(index, 1);
  await saveFile(key, 'Item deleted.');
}

/* -------------------------------------------------------------------------- */
/*  Projects                                                                   */
/* -------------------------------------------------------------------------- */

function categoryLabel(projects, id) {
  const category = (projects.categories || []).find((entry) => entry.id === id);
  return category ? category.label : id || 'Uncategorised';
}

function renderProjects() {
  const app = $('#app');
  const data = ensureData('projects');
  if (!Array.isArray(data.items)) data.items = [];
  if (!Array.isArray(data.categories)) data.categories = [];

  const items = data.items;

  app.appendChild(sectionHead(
    'Projects',
    `${items.length} projects in ${data.categories.length} categories.`,
    [
      button('Manage categories', openCategoriesForm, 'btn btn-secondary'),
      button('Add project', () => openProjectForm(null), 'btn btn-primary')
    ]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No projects yet', 'Add your first project card.', button('Add project', () => openProjectForm(null), 'btn btn-primary')));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const src = previewImageSrc(item.image);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });

    const badges = el('div', { class: 'section-actions' });
    if (item.featured) badges.appendChild(el('span', { class: 'badge gold', text: 'Featured' }));
    badges.appendChild(el('span', { class: 'badge', text: categoryLabel(data, item.category) }));

    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('projects', index, items.length),
      button(item.featured ? 'Unfeature' : 'Feature', () => toggleFeatured(index), 'btn btn-sm btn-secondary'),
      button('Edit', () => openProjectForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('projects', index, item.title), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.title }),
        el('p', { class: 'item-sub', text: item.description }),
        badges
      ),
      actions
    ));
  });

  app.appendChild(list);
}

async function toggleFeatured(index) {
  const data = ensureItems('projects');
  const item = data.items[index];
  if (!item) return;
  item.featured = !item.featured;
  await saveFile('projects', item.featured ? 'Project marked as featured.' : 'Project removed from featured.');
}

function openProjectForm(index) {
  const data = ensureData('projects');
  if (!Array.isArray(data.items)) data.items = [];
  if (!Array.isArray(data.categories)) data.categories = [];

  const isNew = index === null || index === undefined;
  const item = isNew
    ? {
      title: '',
      description: '',
      category: data.categories[0] ? data.categories[0].id : '',
      image: '',
      imageAlt: '',
      technologies: [],
      links: { live: '', github: '' },
      featured: false
    }
    : clone(data.items[index]);

  if (!data.categories.length) {
    toast('Create at least one category before adding a project.', 'error');
    return;
  }

  const titleField = makeField({ name: 'title', label: 'Title', value: item.title, required: true });
  const descriptionField = makeField({ name: 'description', label: 'Description', type: 'textarea', value: item.description, required: true, rows: 3 });
  const categoryField = makeField({
    name: 'category',
    label: 'Category',
    type: 'select',
    value: item.category,
    required: true,
    options: data.categories.map((category) => ({ value: category.id, label: category.label }))
  });
  const imageField = makeField({
    name: 'image',
    label: 'Image path or URL',
    value: item.image,
    required: true,
    help: 'Example: assets/images/ChessMate.png'
  });
  const imageAltField = makeField({ name: 'imageAlt', label: 'Image alt text', value: item.imageAlt });
  const technologiesField = makeField({
    name: 'technologies',
    label: 'Technologies',
    value: joinTags(item.technologies),
    help: 'Comma-separated, for example: Java, Android'
  });
  const liveField = makeField({ name: 'live', label: 'Live URL', type: 'url', value: item.links && item.links.live });
  const githubField = makeField({ name: 'github', label: 'GitHub URL', type: 'url', value: item.links && item.links.github });

  const previewImage = el('div', { class: 'preview-image' });
  const previewTitle = el('h4', { class: 'preview-title' });
  const previewSub = el('p', { class: 'preview-sub' });
  const preview = el(
    'div',
    { class: 'preview-card' },
    previewImage,
    previewTitle,
    previewSub
  );

  const updatePreview = () => {
    clear(previewImage);
    const src = previewImageSrc(inputOf(imageField).value);
    if (src) previewImage.appendChild(el('img', { src, alt: '', loading: 'lazy' }));
    else previewImage.appendChild(el('span', { class: 'help', text: 'Image preview' }));

    previewTitle.textContent = inputOf(titleField).value || 'Project title';
    const categorySelect = inputOf(categoryField);
    const selectedCategory = categorySelect.options[categorySelect.selectedIndex];
    previewSub.textContent = `${inputOf(descriptionField).value || 'Project description'} · ${selectedCategory ? selectedCategory.textContent : 'Category'}`;
  };

  for (const field of [titleField, descriptionField, categoryField, imageField]) {
    inputOf(field).addEventListener('input', updatePreview);
    inputOf(field).addEventListener('change', updatePreview);
  }
  updatePreview();

  const body = el(
    'div',
    {},
    formSection(
      'Project details',
      'The title and description appear under the image. The category controls the public filter.',
      el(
        'div',
        { class: 'form-grid' },
        titleField,
        categoryField,
        wide(descriptionField),
        imageField,
        imageAltField,
        wide(technologiesField)
      )
    ),
    formSection(
      'Links',
      'At least one link is recommended. The card opens the live URL first, then the GitHub URL.',
      el('div', { class: 'form-grid' }, liveField, githubField)
    ),
    formSection(
      'Options',
      'Featured projects are marked in the dashboard. Public ordering follows the list order.',
      makeCheckbox('Featured project', 'featured', item.featured)
    ),
    formSection(
      'Preview',
      'A quick approximation of the public project card.',
      preview
    )
  );

  openEditor({
    title: isNew ? 'Add project' : 'Edit project',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      const description = getField(form, 'description');
      const category = getField(form, 'category');
      const image = getField(form, 'image');

      if (!title || !description || !category || !image) {
        toast('Title, description, category and image are required.', 'error');
        return false;
      }

      const project = {
        id: item.id || makeUniqueId(title, data.items),
        title,
        description,
        category,
        image,
        imageAlt: getField(form, 'imageAlt') || title,
        technologies: parseTags(getField(form, 'technologies')),
        links: {
          live: getField(form, 'live'),
          github: getField(form, 'github')
        },
        featured: getChecked(form, 'featured')
      };

      if (isNew) data.items.push(project);
      else data.items[index] = project;

      return saveFile('projects', isNew ? 'Project added.' : 'Project updated.');
    }
  });
}

function openCategoriesForm() {
  const data = ensureData('projects');
  if (!Array.isArray(data.categories)) data.categories = [];
  if (!Array.isArray(data.items)) data.items = [];

  const rows = el('div', { class: 'repeat-list' });

  const addRow = (category = { label: '', id: '' }) => {
    const labelInput = el('input', {
      type: 'text',
      value: category.label || '',
      placeholder: 'Category label',
      'data-field': 'label'
    });

    const idCode = el('code', { text: category.id || '(auto)' });
    const remove = button('Remove', () => row.remove(), 'btn btn-sm btn-danger repeat-remove');

    const row = el(
      'div',
      { class: 'repeat-row', 'data-category-row': '' },
      el('div', { class: 'field' }, el('label', {}, 'Label'), labelInput),
      el('div', { class: 'field' }, el('label', {}, 'Stable ID'), idCode),
      remove
    );

    row.dataset.id = category.id || '';
    rows.appendChild(row);
    return row;
  };

  if (data.categories.length) {
    for (const category of data.categories) addRow(category);
  } else {
    addRow();
  }

  const body = el(
    'div',
    {},
    formSection(
      'Categories',
      'Renaming a category keeps its stable ID. Removing a category is blocked while projects still use it.',
      rows,
      el('div', { class: 'repeat-add' }, button('Add category', () => addRow(), 'btn btn-secondary'))
    )
  );

  openEditor({
    title: 'Manage project categories',
    submitLabel: 'Save categories',
    body,
    onSubmit: async () => {
      const categoryRows = Array.from(rows.querySelectorAll('[data-category-row]'));
      const used = new Set();
      const next = [];

      for (const row of categoryRows) {
        const labelInput = row.querySelector('[data-field="label"]');
        const label = labelInput ? labelInput.value.trim() : '';
        if (!label) continue;

        const existingId = row.dataset.id;
        let id;

        if (existingId) {
          if (used.has(existingId)) {
            toast('Category IDs must be unique.', 'error');
            return false;
          }
          id = existingId;
          used.add(id);
        } else {
          id = uniqueIdInSet(label, used);
        }

        next.push({ id, label });
      }

      const usedCategory = data.items.find((project) => !used.has(project.category));
      if (usedCategory) {
        toast(`Category “${usedCategory.category}” is still used by a project. Reassign that project first.`, 'error');
        return false;
      }

      data.categories = next;
      return saveFile('projects', 'Categories updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Experience                                                                 */
/* -------------------------------------------------------------------------- */

function renderExperience() {
  const app = $('#app');
  const data = ensureItems('experience');
  const items = data.items;

  app.appendChild(sectionHead(
    'Experience',
    `${items.length} work entries.`,
    [button('Add experience', () => openExperienceForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No experience entries yet', 'Add a role, internship or freelance engagement.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const src = previewImageSrc(item.logo);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });

    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('experience', index, items.length),
      button('Edit', () => openExperienceForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('experience', index, item.title), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.title }),
        el('p', { class: 'item-sub', text: `${item.company || ''} · ${item.period || ''}` })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openExperienceForm(index) {
  const data = ensureItems('experience');
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { title: '', company: '', period: '', description: '', logo: '', logoAlt: '', url: '', technologies: [] }
    : clone(data.items[index]);

  const body = el(
    'div',
    {},
    formSection(
      'Role',
      'The public resume shows the title, dates and description next to the company logo.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'title', label: 'Job title', value: item.title, required: true }),
        makeField({ name: 'company', label: 'Company', value: item.company, required: true }),
        makeField({ name: 'period', label: 'Dates', value: item.period, required: true, placeholder: 'June 2026 - Current' }),
        makeField({ name: 'url', label: 'Company URL', type: 'url', value: item.url }),
        makeField({ name: 'logo', label: 'Logo path or URL', value: item.logo, help: 'Example: assets/images/flyrank.png' }),
        makeField({ name: 'logoAlt', label: 'Logo alt text', value: item.logoAlt }),
        wide(makeField({ name: 'description', label: 'Description', type: 'textarea', value: item.description, required: true, rows: 4 })),
        wide(makeField({ name: 'technologies', label: 'Technologies or skills', value: joinTags(item.technologies), help: 'Comma-separated.' }))
      )
    )
  );

  openEditor({
    title: isNew ? 'Add experience' : 'Edit experience',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      const company = getField(form, 'company');
      const period = getField(form, 'period');
      const description = getField(form, 'description');

      if (!title || !company || !period || !description) {
        toast('Job title, company, dates and description are required.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(`${title}-${company}`, data.items),
        title,
        company,
        period,
        description,
        logo: getField(form, 'logo'),
        logoAlt: getField(form, 'logoAlt') || company,
        url: getField(form, 'url'),
        technologies: parseTags(getField(form, 'technologies'))
      };

      if (isNew) data.items.push(next);
      else data.items[index] = next;

      return saveFile('experience', isNew ? 'Experience added.' : 'Experience updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Education                                                                  */
/* -------------------------------------------------------------------------- */

function renderEducation() {
  const app = $('#app');
  const data = ensureItems('education');
  const items = data.items;

  app.appendChild(sectionHead(
    'Education',
    `${items.length} education entries.`,
    [button('Add education', () => openEducationForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No education entries yet', 'Add a degree, diploma or school record.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const src = previewImageSrc(item.logo);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });

    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('education', index, items.length),
      button('Edit', () => openEducationForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('education', index, item.degree), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.degree }),
        el('p', { class: 'item-sub', text: `${item.institution || ''} · ${item.period || ''}` })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openEducationForm(index) {
  const data = ensureItems('education');
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { degree: '', institution: '', period: '', logo: '', logoAlt: '', url: '' }
    : clone(data.items[index]);

  const body = el(
    'div',
    {},
    formSection(
      'Education',
      'The public resume shows the qualification, institution and dates.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'degree', label: 'Degree or certificate', value: item.degree, required: true }),
        makeField({ name: 'period', label: 'Dates', value: item.period, required: true }),
        wide(makeField({ name: 'institution', label: 'Institution and details', type: 'textarea', value: item.institution, required: true, rows: 3 })),
        makeField({ name: 'url', label: 'Institution URL', type: 'url', value: item.url }),
        makeField({ name: 'logo', label: 'Logo path or URL', value: item.logo, help: 'Example: assets/images/siba-round.png' }),
        makeField({ name: 'logoAlt', label: 'Logo alt text', value: item.logoAlt })
      )
    )
  );

  openEditor({
    title: isNew ? 'Add education' : 'Edit education',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const degree = getField(form, 'degree');
      const institution = getField(form, 'institution');
      const period = getField(form, 'period');

      if (!degree || !institution || !period) {
        toast('Degree, institution and dates are required.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(`${degree}-${institution}`, data.items),
        degree,
        institution,
        period,
        logo: getField(form, 'logo'),
        logoAlt: getField(form, 'logoAlt') || institution,
        url: getField(form, 'url')
      };

      if (isNew) data.items.push(next);
      else data.items[index] = next;

      return saveFile('education', isNew ? 'Education added.' : 'Education updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Volunteering                                                               */
/* -------------------------------------------------------------------------- */

function renderVolunteering() {
  const app = $('#app');
  const data = ensureItems('volunteering');
  const items = data.items;

  app.appendChild(sectionHead(
    'Volunteering',
    `${items.length} organisations.`,
    [button('Add organisation', () => openVolunteeringForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No volunteering entries yet', 'Add an organisation and its positions.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const src = previewImageSrc(item.logo);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });

    const positions = Array.isArray(item.positions) ? item.positions.length : 0;
    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('volunteering', index, items.length),
      button('Edit', () => openVolunteeringForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('volunteering', index, item.organization), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.organization }),
        el('p', { class: 'item-sub', text: `${item.timeline || ''} · ${positions} position${positions === 1 ? '' : 's'}` })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openVolunteeringForm(index) {
  const data = ensureItems('volunteering');
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { organization: '', logo: '', logoAlt: '', timeline: '', location: '', positions: [], links: [] }
    : clone(data.items[index]);

  const positionsContainer = el('div', { class: 'repeat-list' });
  const linksContainer = el('div', { class: 'repeat-list' });

  const addPosition = (position = {}) => {
    const titleInput = el('input', { type: 'text', value: position.title || '', placeholder: 'Position title', 'data-field': 'title' });
    const periodInput = el('input', { type: 'text', value: position.period || '', placeholder: 'Dates', 'data-field': 'period' });
    const descriptionInput = el('textarea', { placeholder: 'Description', 'data-field': 'description' });
    descriptionInput.value = position.description || '';

    const row = el(
      'div',
      { class: 'repeat-row', 'data-position-row': '' },
      el('div', { class: 'field' }, el('label', {}, 'Position title'), titleInput),
      el('div', { class: 'field' }, el('label', {}, 'Dates'), periodInput),
      button('Remove', () => row.remove(), 'btn btn-sm btn-danger repeat-remove'),
      el('div', { class: 'field span-3' }, el('label', {}, 'Description'), descriptionInput)
    );
    row.dataset.id = position.id || '';
    positionsContainer.appendChild(row);
  };

  const addLink = (link = {}) => {
    const labelInput = el('input', { type: 'text', value: link.label || '', placeholder: 'Label', 'data-field': 'label' });
    const urlInput = el('input', { type: 'text', value: link.url || '', placeholder: 'https://...', 'data-field': 'url' });
    const iconSelect = el('select', { 'data-field': 'icon' });
    for (const option of ICON_OPTIONS) {
      iconSelect.appendChild(el('option', { value: option.value }, option.label));
    }
    iconSelect.value = link.icon || '';

    const row = el(
      'div',
      { class: 'repeat-row', 'data-link-row': '' },
      el('div', { class: 'field' }, el('label', {}, 'Label'), labelInput),
      el('div', { class: 'field' }, el('label', {}, 'Icon'), iconSelect),
      button('Remove', () => row.remove(), 'btn btn-sm btn-danger repeat-remove'),
      el('div', { class: 'field span-3' }, el('label', {}, 'URL'), urlInput)
    );
    linksContainer.appendChild(row);
  };

  for (const position of item.positions || []) addPosition(position);
  for (const link of item.links || []) addLink(link);

  const body = el(
    'div',
    {},
    formSection(
      'Organisation',
      'The public resume shows the organisation header, positions and footer links.',
      el(
        'div',
        { class: 'form-grid' },
        wide(makeField({ name: 'organization', label: 'Organisation name', value: item.organization, required: true })),
        makeField({ name: 'timeline', label: 'Organisation dates', value: item.timeline, required: true }),
        makeField({ name: 'location', label: 'Location', value: item.location }),
        makeField({ name: 'logo', label: 'Logo path or URL', value: item.logo }),
        makeField({ name: 'logoAlt', label: 'Logo alt text', value: item.logoAlt })
      )
    ),
    formSection(
      'Positions',
      'Add each role held at this organisation.',
      positionsContainer,
      el('div', { class: 'repeat-add' }, button('Add position', () => addPosition(), 'btn btn-secondary'))
    ),
    formSection(
      'Footer links',
      'Optional LinkedIn, Instagram, Facebook or website buttons.',
      linksContainer,
      el('div', { class: 'repeat-add' }, button('Add link', () => addLink(), 'btn btn-secondary'))
    )
  );

  openEditor({
    title: isNew ? 'Add volunteering organisation' : 'Edit volunteering organisation',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const organization = getField(form, 'organization');
      const timeline = getField(form, 'timeline');

      if (!organization || !timeline) {
        toast('Organisation name and dates are required.', 'error');
        return false;
      }

      const positions = Array.from(positionsContainer.querySelectorAll('[data-position-row]'))
        .map((row) => {
          const title = row.querySelector('[data-field="title"]').value.trim();
          const period = row.querySelector('[data-field="period"]').value.trim();
          const description = row.querySelector('[data-field="description"]').value.trim();
          return {
            id: row.dataset.id || '',
            title,
            period,
            description
          };
        })
        .filter((position) => position.title);

      const usedPositionIds = new Set();
      for (const position of positions) {
        const base = position.id || position.title;
        position.id = uniqueIdInSet(base, usedPositionIds);
      }

      const links = Array.from(linksContainer.querySelectorAll('[data-link-row]'))
        .map((row) => ({
          label: row.querySelector('[data-field="label"]').value.trim(),
          url: row.querySelector('[data-field="url"]').value.trim(),
          icon: row.querySelector('[data-field="icon"]').value
        }))
        .filter((link) => link.label || link.url);

      const next = {
        id: item.id || makeUniqueId(organization, data.items),
        organization,
        logo: getField(form, 'logo'),
        logoAlt: getField(form, 'logoAlt') || organization,
        timeline,
        location: getField(form, 'location'),
        positions,
        links
      };

      if (isNew) data.items.push(next);
      else data.items[index] = next;

      return saveFile('volunteering', isNew ? 'Volunteering entry added.' : 'Volunteering entry updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Skills                                                                     */
/* -------------------------------------------------------------------------- */

function renderSkills() {
  const app = $('#app');
  const data = ensureData('skills');
  if (!Array.isArray(data.categories)) data.categories = [];
  const categories = data.categories;

  app.appendChild(sectionHead(
    'Skills',
    `${categories.length} categories.`,
    [button('Add category', () => openSkillCategoryForm(null), 'btn btn-primary')]
  ));

  if (!categories.length) {
    app.appendChild(emptyState('No skill categories yet', 'Add a category such as Languages or Tools.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  categories.forEach((category, index) => {
    const items = Array.isArray(category.items) ? category.items : [];
    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('skills', index, categories.length),
      button('Edit', () => openSkillCategoryForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteSkillCategory(index), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      el('span', { class: 'badge', text: category.icon && category.icon.type ? category.icon.type : 'no icon' }),
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: category.title }),
        el('p', { class: 'item-sub', text: items.map((item) => item.name).join(', ') || 'No items yet' })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

async function deleteSkillCategory(index) {
  const data = ensureData('skills');
  const category = data.categories[index];
  if (!category) return;
  const confirmed = await confirmAction(`Delete “${category.title}” and all of its skill items?`, 'Delete');
  if (!confirmed) return;
  data.categories.splice(index, 1);
  await saveFile('skills', 'Skill category deleted.');
}

function openSkillCategoryForm(index) {
  const data = ensureData('skills');
  if (!Array.isArray(data.categories)) data.categories = [];
  const isNew = index === null || index === undefined;
  const category = isNew
    ? { title: '', icon: { type: 'ionicon', value: '' }, items: [] }
    : clone(data.categories[index]);

  const itemsContainer = el('div', { class: 'repeat-list' });

  const addItem = (item = {}) => {
    const nameInput = el('input', { type: 'text', value: item.name || '', placeholder: 'Skill name', 'data-field': 'name' });
    const typeSelect = el('select', { 'data-field': 'type' });
    for (const option of SKILL_ICON_TYPES) {
      typeSelect.appendChild(el('option', { value: option.value }, option.label));
    }
    typeSelect.value = item.icon && item.icon.type ? item.icon.type : '';

    const valueInput = el('input', {
      type: 'text',
      value: item.icon && item.icon.value ? item.icon.value : '',
      placeholder: 'logo-python or fa-brands fa-java',
      'data-field': 'value'
    });

    const row = el(
      'div',
      { class: 'repeat-row', 'data-skill-row': '' },
      el('div', { class: 'field' }, el('label', {}, 'Name'), nameInput),
      el('div', { class: 'field' }, el('label', {}, 'Icon type'), typeSelect),
      button('Remove', () => row.remove(), 'btn btn-sm btn-danger repeat-remove'),
      el('div', { class: 'field span-3' }, el('label', {}, 'Icon value'), valueInput)
    );

    itemsContainer.appendChild(row);
  };

  for (const item of category.items || []) addItem(item);

  const iconTypeSelect = el('select', { name: 'iconType' });
  for (const option of SKILL_ICON_TYPES) {
    iconTypeSelect.appendChild(el('option', { value: option.value }, option.label));
  }
  iconTypeSelect.value = category.icon && category.icon.type ? category.icon.type : '';

  const body = el(
    'div',
    {},
    formSection(
      'Category',
      'The category title appears above its skill chips.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'title', label: 'Category title', value: category.title, required: true }),
        el(
          'div',
          { class: 'field' },
          el('label', {}, 'Category icon type'),
          iconTypeSelect
        ),
        wide(makeField({
          name: 'iconValue',
          label: 'Category icon value',
          value: category.icon && category.icon.value ? category.icon.value : '',
          help: 'Ionicon name, Font Awesome classes, or an image path.'
        }))
      )
    ),
    formSection(
      'Skill items',
      'Add each skill chip. Icons are optional.',
      itemsContainer,
      el('div', { class: 'repeat-add' }, button('Add skill', () => addItem(), 'btn btn-secondary'))
    )
  );

  openEditor({
    title: isNew ? 'Add skill category' : 'Edit skill category',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      if (!title) {
        toast('Category title is required.', 'error');
        return false;
      }

      const items = Array.from(itemsContainer.querySelectorAll('[data-skill-row]'))
        .map((row) => {
          const name = row.querySelector('[data-field="name"]').value.trim();
          const type = row.querySelector('[data-field="type"]').value;
          const value = row.querySelector('[data-field="value"]').value.trim();
          return {
            name,
            icon: type ? { type, value } : null
          };
        })
        .filter((item) => item.name);

      const iconType = getField(form, 'iconType');
      const iconValue = getField(form, 'iconValue');

      const next = {
        id: category.id || makeUniqueId(title, data.categories),
        title,
        icon: iconType ? { type: iconType, value: iconValue } : null,
        items
      };

      if (isNew) data.categories.push(next);
      else data.categories[index] = next;

      return saveFile('skills', isNew ? 'Skill category added.' : 'Skill category updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Certifications                                                             */
/* -------------------------------------------------------------------------- */

function renderCertifications() {
  const app = $('#app');
  const data = ensureItems('certifications');
  const items = data.items;

  app.appendChild(sectionHead(
    'Certifications',
    `${items.length} entries. The public section stays hidden while this list is empty.`,
    [button('Add certification', () => openCertificationForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No certifications yet', 'Add a certification and the public resume section will appear automatically.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const src = previewImageSrc(item.logo);
    const thumb = src
      ? el('img', { class: 'item-thumb', src, alt: '', loading: 'lazy' })
      : el('div', { class: 'item-thumb' });

    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('certifications', index, items.length),
      button('Edit', () => openCertificationForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('certifications', index, item.title), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      thumb,
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.title }),
        el('p', { class: 'item-sub', text: `${item.issuer || ''}${item.issuer && item.date ? ' · ' : ''}${item.date || ''}` })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openCertificationForm(index) {
  const data = ensureItems('certifications');
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { title: '', issuer: '', date: '', description: '', url: '', logo: '', logoAlt: '' }
    : clone(data.items[index]);

  const body = el(
    'div',
    {},
    formSection(
      'Certification',
      'The public resume shows the title, issuer/date and description.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'title', label: 'Certification title', value: item.title, required: true }),
        makeField({ name: 'issuer', label: 'Issuer', value: item.issuer }),
        makeField({ name: 'date', label: 'Date', value: item.date, placeholder: '2026' }),
        makeField({ name: 'url', label: 'Credential URL', type: 'url', value: item.url }),
        makeField({ name: 'logo', label: 'Logo path or URL', value: item.logo }),
        makeField({ name: 'logoAlt', label: 'Logo alt text', value: item.logoAlt }),
        wide(makeField({ name: 'description', label: 'Description', type: 'textarea', value: item.description, rows: 3 }))
      )
    )
  );

  openEditor({
    title: isNew ? 'Add certification' : 'Edit certification',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      if (!title) {
        toast('Certification title is required.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(title, data.items),
        title,
        issuer: getField(form, 'issuer'),
        date: getField(form, 'date'),
        description: getField(form, 'description'),
        url: getField(form, 'url'),
        logo: getField(form, 'logo'),
        logoAlt: getField(form, 'logoAlt') || title
      };

      if (isNew) data.items.push(next);
      else data.items[index] = next;

      return saveFile('certifications', isNew ? 'Certification added.' : 'Certification updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Achievements                                                               */
/* -------------------------------------------------------------------------- */

function renderAchievements() {
  const app = $('#app');
  const data = ensureItems('achievements');
  const items = data.items;

  app.appendChild(sectionHead(
    'Achievements',
    `${items.length} entries. The public section stays hidden while this list is empty.`,
    [button('Add achievement', () => openAchievementForm(null), 'btn btn-primary')]
  ));

  if (!items.length) {
    app.appendChild(emptyState('No achievements yet', 'Add an award, milestone or recognition.'));
    return;
  }

  const list = el('div', { class: 'item-list' });

  items.forEach((item, index) => {
    const actions = el(
      'div',
      { class: 'item-actions' },
      orderButtons('achievements', index, items.length),
      button('Edit', () => openAchievementForm(index), 'btn btn-sm btn-secondary'),
      button('Delete', () => deleteItem('achievements', index, item.title), 'btn btn-sm btn-danger')
    );

    list.appendChild(el(
      'div',
      { class: 'item-row' },
      el('span', { class: 'badge', text: item.date || 'achievement' }),
      el(
        'div',
        { class: 'item-main' },
        el('h3', { class: 'item-title', text: item.title }),
        el('p', { class: 'item-sub', text: item.description })
      ),
      actions
    ));
  });

  app.appendChild(list);
}

function openAchievementForm(index) {
  const data = ensureItems('achievements');
  const isNew = index === null || index === undefined;
  const item = isNew
    ? { title: '', date: '', description: '' }
    : clone(data.items[index]);

  const body = el(
    'div',
    {},
    formSection(
      'Achievement',
      'Keep it short and specific.',
      el(
        'div',
        { class: 'form-grid' },
        makeField({ name: 'title', label: 'Title', value: item.title, required: true }),
        makeField({ name: 'date', label: 'Date', value: item.date }),
        wide(makeField({ name: 'description', label: 'Description', type: 'textarea', value: item.description, rows: 3 }))
      )
    )
  );

  openEditor({
    title: isNew ? 'Add achievement' : 'Edit achievement',
    body,
    onSubmit: async () => {
      const form = $('#editor-form');
      const title = getField(form, 'title');
      if (!title) {
        toast('Achievement title is required.', 'error');
        return false;
      }

      const next = {
        id: item.id || makeUniqueId(title, data.items),
        title,
        date: getField(form, 'date'),
        description: getField(form, 'description')
      };

      if (isNew) data.items.push(next);
      else data.items[index] = next;

      return saveFile('achievements', isNew ? 'Achievement added.' : 'Achievement updated.');
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Init                                                                       */
/* -------------------------------------------------------------------------- */

function init() {
  const siteLink = $('#site-link');
  if (siteLink) siteLink.href = PUBLIC_SITE_URL;

  const reloadButton = $('#reload-btn');
  if (reloadButton) reloadButton.addEventListener('click', loadAll);

  const logoutButton = $('#logout-btn');
  if (logoutButton) logoutButton.addEventListener('click', logout);

  const menuToggle = $('#menu-toggle');
  if (menuToggle) {
    menuToggle.addEventListener('click', () => {
      const sidebar = $('#sidebar');
      if (sidebar) sidebar.classList.toggle('open');
    });
  }

  for (const link of document.querySelectorAll('[data-view]')) {
    link.addEventListener('click', () => setView(link.dataset.view));
  }

  const editorClose = $('#editor-close');
  const editorCancel = $('#editor-cancel');
  if (editorClose) editorClose.addEventListener('click', closeEditor);
  if (editorCancel) editorCancel.addEventListener('click', closeEditor);

  const editorDialog = $('#editor-dialog');
  if (editorDialog) {
    editorDialog.addEventListener('click', (event) => {
      if (event.target === editorDialog) closeEditor();
    });
  }

  loadAll();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
