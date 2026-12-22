"""Builds the generated parts of the plugin from its feature folders.

    python tools/build.py [plugin root]        (default: ./plugin beside this folder)

A feature is a folder `hooks/<name>/` holding:

  feature.json    { "name", "title", "about", "order", "shared": [...], "options": {...} }
                  ("allOptions": true hands setup() the whole plugin's options, not only its own)
  register.ts(x)  exports setup(options), own(on) and one function declaration per name in "shared"
  contract.d.ts   (optional) the feature's own state contract

From those this writes, and nothing else:

  hooks/register.tsx         the one hooks module: switches, setup, and one hook per shared event
  hooks/features.ts          the list of features, for the guide and the tests
  hooks/<name>/types.ts      the contract's types, for the feature's own code to import
  types/index.d.ts           the merged, self-contained contract (types prefixed per feature)
  .claude-plugin/plugin.json its userConfig (one on/off switch per feature, then each feature's options)

The engine takes one hooks module per plugin, one registration per event and matcher, and follows `$`
only into function declarations. So an event several features hear gets one hook here, which calls
each feature's handler in turn, outermost first by "order".
"""
import json, os, re, sys

sys.stdout.reconfigure(encoding='utf-8')
ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'plugin'))
HOOKS = os.path.join(ROOT, 'hooks')

# handler name -> (event, matcher source or None, is it a stream)
SHARED = {
    'sessionStart': ('session.start', None, False),
    'sessionEnd': ('session.end', None, False),
    'sessionCompact': ('session.compact', None, False),
    'sessionMeasure': ('session.measure', None, False),
    'turnStart': ('turn.start', None, False),
    'turnStep': ('turn.step', None, True),
    'turnComplete': ('turn.complete', None, False),
    'agentSpawn': ('agent.spawn', None, False),
    'toolCall': ('tool.call', None, False),
    'promptSubmit': ('prompt.submit', None, False),
    'promptCompose': ('prompt.compose', None, False),
    'classicSessionStart': ('classic.SessionStart', None, False),
    'classicUserPromptSubmit': ('classic.UserPromptSubmit', None, False),
}
BAND = 'abovePrompt'  # not a chain: each feature answers its own row or null, and the rows stack


def cap(name):
    return name[0].upper() + name[1:]


def read(path):
    return open(path, encoding='utf-8').read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    old = read(path) if os.path.exists(path) else None
    if old != text:
        open(path, 'w', encoding='utf-8', newline='\n').write(text)


def block(text, start):
    """The index just past the brace that closes the one opening at or after `start`."""
    i = text.index('{', start)
    depth = 0
    for j in range(i, len(text)):
        if text[j] == '{':
            depth += 1
        elif text[j] == '}':
            depth -= 1
            if depth == 0:
                return i, j + 1
    raise ValueError('unbalanced braces')


def split_contract(text):
    """(types, state body, the rest of the declare-module block) of one feature's contract."""
    text = text.replace('\r\n', '\n')
    m = re.search(r"declare module ['\"]claude-code['\"]\s*", text)
    if not m:
        return text, '', ''
    a, b = block(text, m.start())
    types = text[:m.start()] + text[b:]
    inner = text[a + 1:b - 1]
    s = re.search(r'interface PluginState\s*', inner)
    if not s:
        return types, '', inner
    sa, sb = block(inner, s.start())
    rest = inner[:s.start()] + inner[sb:]
    plugin_state = inner[sa + 1:sb - 1]
    pa, pb = block(plugin_state, 0)  # the one entry: '<old plugin name>': { ... }
    return types, plugin_state[pa + 1:pb - 1], rest


def exported(types):
    return re.findall(r'^export (?:declare )?(?:type|interface) (\w+)', types, flags=re.M)


def prefixed(text, names, prefix):
    for name in sorted(names, key=len, reverse=True):
        text = re.sub(r"(?<![\w.'\"$])" + re.escape(name) + r"(?![\w'\"])", prefix + name, text)
    return text


def keyed(body, feature):
    """State keys gain the feature's name: `flow: X` -> `'savvy.flow': X`. Top level of the body only."""
    out, depth = [], 0
    for line in body.split('\n'):
        if depth == 0:
            line = re.sub(r"^(\s*)(?:(['\"])([^'\"]+)\2|([A-Za-z_$][\w$]*))(\??):", lambda m: f"{m.group(1)}'{feature}.{m.group(3) or m.group(4)}'{m.group(5)}:", line, count=1)
        depth += line.count('{') - line.count('}')
        out.append(line)
    return '\n'.join(out)


features = []
for name in sorted(os.listdir(HOOKS)):
    spec = os.path.join(HOOKS, name, 'feature.json')
    if os.path.exists(spec):
        f = json.load(open(spec, encoding='utf-8'))
        assert f['name'] == name, (name, f['name'])
        f['file'] = next(x for x in ('register.tsx', 'register.ts') if os.path.exists(os.path.join(HOOKS, name, x)))
        for h in f.get('shared', []):
            assert h in SHARED or h == BAND, f'{name}: unknown shared handler {h}'
        features.append(f)
features.sort(key=lambda f: (f.get('order', 50), f['name']))
assert features, 'no features found'

# ---------------------------------------------------------------- the contract
types_out, state_out, rest_out = [], [], []
for f in features:
    path = os.path.join(HOOKS, f['name'], 'contract.d.ts')
    if not os.path.exists(path):
        continue
    types, state, rest = split_contract(read(path))
    write(os.path.join(HOOKS, f['name'], 'types.ts'), '// GENERATED from contract.d.ts by tools/build.py: edit that file, not this one.\n' + types.strip() + '\n')
    names, prefix = exported(types), cap(f['name'])
    types_out.append(f"// ---- {f['name']}\n" + prefixed(types, names, prefix).strip())
    if state.strip():
        state_out.append(f"      // {f['name']}\n" + prefixed(keyed(state.strip('\n'), f['name']), names, prefix))
    if rest.strip():
        rest_out.append(prefixed(rest.strip('\n'), names, prefix))
contract = '// GENERATED by tools/build.py from each hooks/<feature>/contract.d.ts. Do not edit.\n\n' + '\n\n'.join(types_out)
contract += "\n\ndeclare module 'claude-code' {\n" + ('\n'.join(rest_out) + '\n' if rest_out else '') + "  interface PluginState {\n    houseflow: {\n" + '\n'.join(state_out) + '\n    }\n  }\n}\n'
write(os.path.join(ROOT, 'types', 'index.d.ts'), contract)

# ---------------------------------------------------------------- the hooks module
# Every call into a feature is shielded (hooks/faults.ts): a feature that throws is noted and the
# event goes on to the next feature, instead of the engine skipping the one hook they all share.
lines = ['// GENERATED by tools/build.py from hooks/<feature>/feature.json. Do not edit by hand.', '//',
         '// The one hooks module of the plugin. Each feature lives in its own folder; this file', '// switches them on or off, hands each its options, and stands on the events they share. Every',
         '// call into a feature is shielded: one that throws is noted for /houseflow-guide problems, and the', '// event carries on to the next feature.', '',
         "import type { Register } from 'claude-code'", '', "import { listFaults, newFaults, note, resetFaults, shielded, shieldedStream } from './faults'", "import { sub } from './shared'"]
for f in features:
    n = f['name']
    names = ['own', 'setup'] + f.get('shared', [])
    lines.append('import { ' + ', '.join(f'{x} as {n}{cap(x)}' for x in names) + f" }} from './{n}/{os.path.splitext(f['file'])[0]}'")
lines += ['', '// Which features are on, set from the options each time the module loads.',
          'const F = { ' + ', '.join(f"{f['name']}: true" for f in features) + ' }', '',
          'export const register: Register = (on, options) => {']
for f in features:
    # Off by default means off unless switched on, whether or not the engine hands over the defaults.
    lines.append(f"  F.{f['name']} = options.{f['name']} " + ("!== 'off'" if f.get('default', 'on') == 'on' else "=== 'on'"))
lines += ['', '  resetFaults()', '  // A feature whose setup fails is switched off for this load.']
for f in features:
    n = f['name']
    given = 'options' if f.get('allOptions') else f"sub(options, '{n}_')"
    lines += [f"  if (F.{n}) {{", '    try {', f"      {n}Setup({given})", '    } catch (error) {', f"      F.{n} = false", f"      note('{n}', 'setup', error)", '    }', '  }']


def call(f, handler, event, e, nxt, is_stream):
    n = f['name']
    shield = 'shieldedStream' if is_stream else 'shielded'
    return f"F.{n} ? {shield}('{n}', '{event}', {e}, {nxt}, (ev, nx) => {n}{cap(handler)}($, ev, nx)) : {nxt}({e})"


for handler, (event, matcher, is_stream) in SHARED.items():
    chain = [f for f in features if handler in f.get('shared', [])]
    if not chain:
        continue
    lines += ['', f"  // {event}: " + ', then '.join(f['name'] for f in chain) + ', then the engine.']
    head = f"  on('{event}', " + (f'{matcher}, ' if matcher else '') + ('async function* ($, e, next) {' if is_stream else 'async ($, e, next) => {')
    lines.append(head)
    prev = 'next'
    for i in range(len(chain) - 1, 0, -1):
        lines.append(f"    const n{i} = ((e{i}: typeof e) => ({call(chain[i], handler, event, f'e{i}', prev, is_stream)})) as typeof next")
        prev = f'n{i}'
    first = call(chain[0], handler, event, 'e', prev, is_stream)
    if is_stream:
        lines.append(f"    return yield* ({first})")
    elif handler == 'sessionStart':
        # With the guide on, a failure is also kept in the store (houseflow.faults, each with its time),
        # so it can be read from disk without anyone having to relay it.
        lines += [f"    const started = await ({first})", '    if (F.guide && newFaults() > 0) {', "      $.ui.toast('[houseflow] a feature had a problem starting. /houseflow-guide problems says which.')",
                  "      await $.store.set('houseflow.faults', listFaults()).catch(() => {})", '    }', '    return started']
    else:
        lines += [f"    const answer = await ({first})", "    if (F.guide && newFaults() > 0) await $.store.set('houseflow.faults', listFaults()).catch(() => {})", '    return answer']
    lines.append('  })')

band = [f for f in sorted(features, key=lambda f: (f.get('bandOrder', f.get('order', 50)), f['name'])) if BAND in f.get('shared', [])]
if band:
    lines += ['', '  // The band above the prompt is one row per plugin: each feature answers its part or null,', '  // and the parts stack in order. With none, the row is left to the engine.',
              "  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {", '    const rows: { key: string; row: unknown }[] = []']
    for f in band:
        n = f['name']
        lines += [f"    if (F.{n}) {{", '      try {', f"        const row = await {n}AbovePrompt($, e)", f"        if (row !== null && row !== undefined) rows.push({{ key: '{n}', row }})", '      } catch (error) {', f"        note('{n}', 'band', error)", '      }', '    }']
    lines += ['    if (rows.length === 0) return next(e)', '    const { Box } = $.ui.resolve(e)',
              '    return (', '      <Box flexDirection="column">', '        {rows.map(r => (', '          <Box key={`houseflow-${r.key}`} flexDirection="column">', '            {r.row as never}', '          </Box>', '        ))}', '      </Box>', '    )', '  })']
# A plugin's registrations nest in order, first outermost. The shared hooks go first so that the
# features which watch every call (a tool.call with no matcher, say) also see the calls another
# feature answers by itself or holds (a tool of its own, a held shell command).
lines += ['', '  // What only one feature stands on, inside the shared hooks above. A registration the engine', '  // refuses (the same event and matcher twice) is noted instead of failing the whole plugin.']
for f in features:
    n = f['name']
    lines += [f"  if (F.{n}) {{", '    try {', f"      {n}Own(on)", '    } catch (error) {', f"      note('{n}', 'register', error)", '    }', '  }']
lines += ['}', '']
write(os.path.join(HOOKS, 'register.tsx'), '\n'.join(lines))

# ---------------------------------------------------------------- the manifest's options
mp = os.path.join(ROOT, '.claude-plugin', 'plugin.json')
manifest = json.load(open(mp, encoding='utf-8'))
config = {}
for f in features:
    config[f['name']] = {'type': 'string', 'title': f['title'], 'description': f"on / off: {f['about']}", 'default': f.get('default', 'on'), 'options': ['on', 'off'] if f.get('default', 'on') == 'on' else ['off', 'on']}
for f in features:
    for key, field in f.get('options', {}).items():
        field = dict(field)
        field['title'] = f"{f['title']}: {field.get('title', key)}"
        config[f"{f['name']}_{key}"] = field
manifest['userConfig'] = config
manifest['types'] = './types/index.d.ts'
write(mp, json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')

# The test helper needs the list of features to switch the others off.
info = [{'name': f['name'], 'title': f['title'], 'about': f['about'], 'isOnByDefault': f.get('default', 'on') == 'on'} for f in features]
write(os.path.join(HOOKS, 'features.ts'), '// GENERATED by tools/build.py. Do not edit.\nexport const FEATURES = [' + ', '.join(f"'{f['name']}'" for f in features) + '] as const\n\n'
      + '/** Each feature as the options screen and /houseflow-guide name it, in load order. */\nexport const FEATURE_INFO: readonly { name: string; title: string; about: string; isOnByDefault: boolean }[] = ' + json.dumps(info, indent=2, ensure_ascii=False) + '\n')
print('built:', ', '.join(f['name'] for f in features), '|', len(config), 'options')
