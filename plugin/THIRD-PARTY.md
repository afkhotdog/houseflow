# Third-party work

[houseflow] is released under the MIT licence (see [LICENSE](LICENSE)). Some of it began as someone else's work.

| Part | Where it came from | Author | Licence |
| --- | --- | --- | --- |
| `plugin/hooks/savvy` (the progress line and its `progress` and `step` tools) and the first versions of `plugin/skills/houseflow` and `plugin/agents` | Savvy Progress 1.2.1 and Savvy Flow 1.2.0, [claude-kit](https://github.com/JohnnyVizz/claude-kit) | JohnnyVizz | MIT |

All of it has been changed heavily since. The original licence is at the end of this file.

Smaller debts:

- `hashOf` in `plugin/hooks/savvy/register.tsx` is cyrb53 by [bryc](https://github.com/bryc/code), in the public domain.
- The list of `sudo` switches in `plugin/hooks/gate/parse.ts` matches the one in Anthropic's [Blast Radius](https://github.com/anthropics/claude-code-playground) (Apache-2.0). Both come from sudo's own manual; none of its code is used.

## Savvy Progress and Savvy Flow

```
MIT License

Copyright (c) 2026 johnnyvizz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
