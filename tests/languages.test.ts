// The kinds of file an editor knows (src/shared/languages.ts): told from a name, from a first
// line, or from the word a fenced block carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpreterOf, LANGUAGES, languageById, languageNamed, languageOf, PLAIN_TEXT } from '../src/shared/languages.ts';

const id = (path: string, firstLine = ''): string => languageOf(path, firstLine).id;

test('the extension tells the kind, whatever its case and wherever the file lies', () => {
  assert.deepEqual(
    ['src/app.ts', 'a/b/View.SWIFT', 'lib.rs', 'main.go', 'x.d.ts', 'page.tsx', 'style.scss', 'notes.md', 'Info.plist', 'Localizable.xcstrings', 'run.command'].map((path) => id(path)),
    ['typescript', 'swift', 'rust', 'go', 'typescript', 'tsx', 'scss', 'markdown', 'xml', 'json', 'shell'],
  );
});

test('a file known by its whole name needs no extension', () => {
  assert.deepEqual(
    ['Dockerfile', 'docker/Dockerfile.dev', 'Makefile', 'Gemfile', 'ios/Podfile', '.zshrc', '.editorconfig', '.env', '.env.local', 'CMakeLists.txt', 'Podfile.lock'].map((path) => id(path)),
    ['dockerfile', 'dockerfile', 'makefile', 'ruby', 'ruby', 'shell', 'ini', 'ini', 'ini', 'cmake', 'yaml'],
  );
  // A dot at the start is part of the name, not the start of an extension.
  assert.equal(id('.swift'), 'text');
});

test('a script without an extension is told from the program its first line runs', () => {
  assert.equal(interpreterOf('#!/bin/bash -e'), 'bash');
  assert.equal(interpreterOf('#!/usr/bin/env python3'), 'python3');
  assert.equal(interpreterOf('#!/usr/bin/env -S node --experimental-strip-types'), 'node');
  assert.equal(interpreterOf('#! /usr/local/bin/python3.12'), 'python3');
  assert.equal(interpreterOf('echo hello'), null);
  assert.equal(id('bin/deploy', '#!/usr/bin/env bash'), 'shell');
  assert.equal(id('bin/tool', '#!/usr/bin/env node'), 'javascript');
  assert.equal(id('bin/tool', 'just words'), 'text');
  // The name wins over the first line.
  assert.equal(id('tool.rb', '#!/bin/sh'), 'ruby');
});

test('what is not known is plain text, and plain text comes first in the list', () => {
  assert.equal(languageOf('archive.xyz'), PLAIN_TEXT);
  assert.equal(languageOf('LICENSE'), PLAIN_TEXT);
  assert.equal(LANGUAGES[0], PLAIN_TEXT);
  const names = LANGUAGES.slice(1).map((language) => language.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
});

test('no extension, file name or program belongs to two kinds', () => {
  for (const key of ['ext', 'files', 'run'] as const) {
    const seen = new Map<string, string>();
    for (const language of LANGUAGES) {
      for (const word of language[key] ?? []) {
        assert.equal(seen.get(word), undefined, `${key} "${word}" is in ${seen.get(word)} and ${language.id}`);
        assert.equal(word, word.toLowerCase(), `${key} "${word}" is written in lower case`);
        seen.set(word, language.id);
      }
    }
  }
  assert.equal(new Set(LANGUAGES.map((language) => language.id)).size, LANGUAGES.length);
});

test('a fenced block names its language by id, extension, name or another word for it', () => {
  assert.deepEqual(
    ['ts', 'TypeScript', 'swift', 'sh', 'bash', 'console', 'c++', 'golang', 'docker', 'yml', 'objective-c', 'py'].map((word) => languageNamed(word)?.id),
    ['typescript', 'typescript', 'swift', 'shell', 'shell', 'shell', 'cpp', 'go', 'dockerfile', 'yaml', 'objc', 'python'],
  );
  assert.equal(languageNamed(''), null);
  assert.equal(languageNamed('klingon'), null);
  assert.equal(languageById('swift')?.name, 'Swift');
  assert.equal(languageById('nope'), null);
});

test('what is usual for a language: its indentation, and whether it is prose', () => {
  assert.equal(languageOf('a.py').indent, 4);
  assert.equal(languageOf('a.swift').indent, 4);
  assert.equal(languageOf('a.go').indent, 'tab');
  assert.equal(languageOf('Makefile').indent, 'tab');
  assert.equal(languageOf('a.ts').indent, undefined, 'TypeScript follows Settings');
  assert.ok(languageOf('README.md').prose);
  assert.ok(languageOf('notes.txt').prose);
  assert.ok(!languageOf('server.log').prose, 'a log is not wrapped');
  assert.ok(languageOf('a.py').offside && languageOf('a.yaml').offside && !languageOf('a.ts').offside);
});
