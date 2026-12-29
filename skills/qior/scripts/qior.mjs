#!/usr/bin/env node
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname, basename, extname} from 'node:path';
import {parseArgs} from 'node:util';
import {bundle} from './render.mjs';

const help = `QIOR, portable decision sheets. Requires Node.js 22 or later.

  node qior.mjs render packet.json --out decisions.html
  node qior.mjs validate packet.json
  node qior.mjs compare a.png b.html "Quieter=c.png" [--ask "Which one?"] --out compare.html
  node qior.mjs viewer --out viewer.html

compare takes 2 to 12 local pictures or HTML pages, each with an optional name.
Paths to compared files resolve relative to packet.json.
Output paths resolve relative to the current directory.
Success writes a JSON result to stdout. Errors go to stderr with exit code 1.
No server, network access, npm install, or API key is required.
For one live list across projects, see pool.mjs --help.`;

function comparePacket(files, ask = 'Which one should we use?') {
  if (files.length < 2) throw Error('compare needs at least two files.');
  const options = files.map(entry => {
    const [, name, file] = /^([^=\\/]+)=(.+)$/s.exec(entry) || [null, basename(entry, extname(entry)), entry];
    return {text:name, file};
  });
  return {id:'compare', revision:1, title:'Side by side', questions:[{id:'1', kind:'comparison', question:ask, implications:'The one you pick is the one I carry forward.', options}]};
}

try {
  const {values, positionals} = parseArgs({allowPositionals:true, options:{out:{type:'string'},ask:{type:'string'},help:{type:'boolean',short:'h'}}});
  if (values.help || !positionals.length) {
    console.log(help);
  } else {
    const [command, ...rest] = positionals;
    const comparing = command === 'compare';
    const [source, ...extra] = comparing ? [] : rest;
    if (values.ask && !comparing) throw Error('--ask goes with compare.');
    if (!['render','validate','viewer','compare'].includes(command)) throw Error(`Unknown command: ${command}. Use --help.`);
    if (extra.length || (command === 'viewer' && source)) throw Error('Unexpected positional arguments. Use --help.');
    if (!comparing && command !== 'viewer' && !source) throw Error('Supply a question JSON file.');
    if (command === 'validate' && values.out) throw Error('validate does not write an output file.');
    if (command !== 'validate' && !values.out) throw Error('Supply --out with the destination HTML file.');
    const inputPath = source ? resolve(source) : null;
    const outputPath = values.out ? resolve(values.out) : null;
    if (inputPath === outputPath) throw Error('The output must not overwrite the input JSON file.');
    const input = comparing ? comparePacket(rest, values.ask) : inputPath ? JSON.parse(await readFile(inputPath,'utf8')) : null;
    const warnings = [];
    if (command !== 'viewer' && input === null) throw Error('Supply a question packet. Use viewer to create a blank viewer.');
    const html = await bundle(input,inputPath ? dirname(inputPath) : process.cwd(),warnings);
    const note = warnings.length ? {warnings} : {};
    if (command === 'validate') {
      console.log(JSON.stringify({valid:true,packetId:input.id,revision:input.revision,questions:input.questions.length,...note}));
    } else {
      await mkdir(dirname(outputPath),{recursive:true});
      await writeFile(outputPath,html);
      console.log(JSON.stringify({path:outputPath,bytes:Buffer.byteLength(html),questions:input?.questions.length || 0,...note}));
    }
  }
} catch(error) {
  console.error(`QIOR: ${error.message}`);
  process.exitCode = 1;
}
