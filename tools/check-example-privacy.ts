// SPDX-License-Identifier: Apache-2.0
// A regression check for common leaks; published recordings still need manual review.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {gunzipSync, inflateSync, zstdDecompressSync} from 'node:zlib';
import {decodeFields, tracePackets} from '../packages/pi-tracing/extensions/pi-tracing/test-proto.ts';
import {isTarArchive, unpackTar} from './tar.ts';

export function privacyFindings(text: string): string[] {
  const findings = new Set<string>();
  for (const match of text.matchAll(/[\w.+%-]+@([\w.-]+\.[a-zA-Z]{2,})/g)) {
    if (!/^(?:example\.(?:com|org|net)|users\.noreply\.github\.com|dev\.agentprof|org\.pytorch)$/.test(match[1]!)) {
      findings.add('email address');
    }
  }
  for (const match of text.matchAll(/(?:\/(?:home|Users)\/|[A-Z]:\\+Users\\+)([\w.-]+)/g)) {
    if (!['example', 'user', 'runner'].includes(match[1]!)) findings.add('personal home directory');
  }
  if (/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----)/.test(text)) {
    findings.add('credential pattern');
  }
  if (/\b(?:authorization["']?\s*[:=]\s*["']?\s*bearer|(?:api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["'][A-Za-z0-9_/-]{16})/i.test(text)) {
    findings.add('credential assignment');
  }
  return [...findings];
}

export function patchPrivacyFindings(text: string): string[] {
  const reviewedAuthor = /^(From [0-9a-f]{40} Mon Sep 17 00:00:00 2001\r?\n)From: David Reveman <dreveman@gmail\.com>(?=\r?\nDate:)/;
  return privacyFindings(text.replace(reviewedAuthor, '$1From: David Reveman <author@example.com>'));
}

export function tracePrivacyFindings(bytes: Uint8Array, depth = 0): string[] {
  assert.ok(depth < 8, 'Unexpected compressed trace nesting');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return tracePrivacyFindings(gunzipSync(bytes, {maxOutputLength: 64 * 1024 * 1024}), depth + 1);
  }
  // Inspect every recording in a multi-file TAR, including gzip members.
  if (isTarArchive(bytes)) {
    const findings = new Set<string>();
    for (const member of unpackTar(bytes)) {
      for (const finding of tracePrivacyFindings(member.bytes, depth + 1)) findings.add(finding);
    }
    return [...findings];
  }
  // These patterns remain visible in protobuf string fields. Also inspect any
  // compressed packet streams, which a strings/grep-only check would miss.
  const findings = new Set<string>();
  for (const packet of tracePackets(bytes)) {
    for (const field of decodeFields(packet)) {
      if (!field.bytes) continue;
      // TracePacket.compressed_packets (deflate) and zstd_compressed_packets.
      const decompress = field.number === 50 ? inflateSync : field.number === 133 ? zstdDecompressSync : undefined;
      const matches = decompress
        ? tracePrivacyFindings(decompress(field.bytes, {maxOutputLength: 64 * 1024 * 1024}), depth + 1)
        : privacyFindings(Buffer.from(field.bytes).toString('utf8'));
      for (const finding of matches) findings.add(finding);
    }
  }
  return [...findings];
}

if (import.meta.main) {
  const files = execFileSync('git', ['ls-files', '-z'], {encoding: 'utf8'}).split('\0').filter(Boolean);
  let traces = 0;
  const failures: string[] = [];
  for (const file of files) {
    let findings: string[];
    if (file.endsWith('.pftrace') || (file.startsWith('examples/') && file.endsWith('.tar'))) {
      findings = tracePrivacyFindings(readFileSync(file));
      traces++;
    } else if (file.endsWith('example_trace.ts')) {
      const match = readFileSync(file, 'utf8').match(/BASE64 = '([^']+)'/);
      assert.ok(match, `Missing bundled trace in ${file}`);
      findings = tracePrivacyFindings(Buffer.from(match[1]!, 'base64'));
      traces++;
    } else if (file.startsWith('third_party/patches/')) {
      findings = patchPrivacyFindings(readFileSync(file, 'utf8'));
    } else if (file.startsWith('examples/')) {
      findings = privacyFindings(readFileSync(file, 'utf8'));
    } else continue;
    // Report locations and categories without echoing potentially private data.
    if (findings.length) failures.push(`${file}: ${findings.join(', ')}`);
  }
  assert.ok(traces > 0, 'No tracked example traces found');
  assert.deepEqual(failures, [], 'Review private data before publishing examples');
  console.log(`PASS example privacy: ${traces} source/bundled traces, example files and patches`);
}
