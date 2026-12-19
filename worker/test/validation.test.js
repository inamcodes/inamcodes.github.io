import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_ALLOWED_FILES,
  ValidationError,
  isSafeUrl,
  parseAllowedFiles,
  validateContent
} from '../src/validation.js';

function readData(file) {
  const url = new URL(`../../data/${file}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function expectValidationError(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ValidationError, `expected ValidationError, got ${error}`);
    assert.match(error.message, pattern);
    return true;
  });
}

for (const file of DEFAULT_ALLOWED_FILES) {
  test(`accepts the current data/${file}`, () => {
    assert.equal(validateContent(file, readData(file)), true);
  });
}

test('rejects duplicate project ids', () => {
  const projects = readData('projects.json');
  projects.items.push(clone(projects.items[0]));
  expectValidationError(() => validateContent('projects.json', projects), /duplicate id/i);
});

test('rejects duplicate category ids', () => {
  const projects = readData('projects.json');
  projects.categories.push(clone(projects.categories[0]));
  expectValidationError(() => validateContent('projects.json', projects), /duplicate id/i);
});

test('rejects unsafe HTML and JavaScript strings', () => {
  const profile = readData('profile.json');
  profile.about.paragraphs.push('<script>alert(1)</script>');
  expectValidationError(() => validateContent('profile.json', profile), /unsafe/i);

  const projects = readData('projects.json');
  projects.items[0].title = 'javascript:alert(1)';
  expectValidationError(() => validateContent('projects.json', projects), /unsafe/i);
});

test('rejects invalid URLs', () => {
  const socials = readData('socials.json');
  socials.items[0].url = 'ftp://example.com/file';
  expectValidationError(() => validateContent('socials.json', socials), /URL/i);
});

test('rejects projects pointing at a missing category', () => {
  const projects = readData('projects.json');
  projects.items[0].category = 'does-not-exist';
  expectValidationError(() => validateContent('projects.json', projects), /existing category/i);
});

test('rejects missing required profile fields', () => {
  const profile = readData('profile.json');
  delete profile.name;
  expectValidationError(() => validateContent('profile.json', profile), /name is required/i);

  const invalidEmail = readData('profile.json');
  invalidEmail.contact.email = 'not-an-email';
  expectValidationError(() => validateContent('profile.json', invalidEmail), /valid email/i);
});

test('rejects invalid skill icons', () => {
  const skills = readData('skills.json');
  skills.categories[0].icon.type = 'unknown';
  expectValidationError(() => validateContent('skills.json', skills), /one of/i);

  const invalidIonicon = readData('skills.json');
  invalidIonicon.categories[0].icon.value = 'Bad Value!';
  expectValidationError(() => validateContent('skills.json', invalidIonicon), /Ionicon/i);
});

test('rejects oversized strings and too many entries', () => {
  const achievements = readData('achievements.json');
  achievements.items.push({
    id: 'huge',
    title: 'Huge',
    date: '',
    description: 'x'.repeat(20001)
  });
  expectValidationError(() => validateContent('achievements.json', achievements), /too long/i);

  const socials = readData('socials.json');
  socials.items = Array.from({ length: 51 }, (_, index) => ({
    id: `item-${index}`,
    label: 'Item',
    url: 'https://example.com',
    icon: 'website'
  }));
  expectValidationError(() => validateContent('socials.json', socials), /too many/i);
});

test('rejects forbidden prototype keys', () => {
  const content = JSON.parse('{"__proto__":{"polluted":true},"items":[]}');
  expectValidationError(() => validateContent('achievements.json', content), /forbidden key/i);
});

test('parseAllowedFiles handles defaults, custom lists and bad paths', () => {
  assert.deepEqual(parseAllowedFiles(''), [...DEFAULT_ALLOWED_FILES]);
  assert.deepEqual(parseAllowedFiles('profile.json, socials.json,profile.json'), ['profile.json', 'socials.json']);

  assert.throws(
    () => parseAllowedFiles('../secret.json'),
    (error) => error instanceof ValidationError && error.status === 500
  );
});

test('isSafeUrl accepts assets and http(s) only', () => {
  assert.equal(isSafeUrl('assets/images/avatar.png'), true);
  assert.equal(isSafeUrl('https://example.com/profile'), true);
  assert.equal(isSafeUrl('http://example.com/profile'), true);
  assert.equal(isSafeUrl(''), true);
  assert.equal(isSafeUrl('', { allowEmpty: false }), false);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeUrl('assets/../secret.json'), false);
  assert.equal(isSafeUrl('/assets/images/avatar.png'), false);
});
