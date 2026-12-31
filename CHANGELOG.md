# Changelog

## 1.1.0

Agents stop paying to wait, and a job looks before it builds.

- **No waiting agents.** An agent that only looks at a log again and again is told after 10 minutes and refused more waiting after 30. It reports what is done and leaves the command to Claude, which runs it in the background at no cost and continues the agent with the result.
- **Planned time.** Each task of a plan can have its minutes. Past them the agent is told to wrap up and Claude is told with its next report. Waiting is not counted as work, and nobody is cut off.
- **Times from the clock.** Claude reads the time, and how long the job has run, with every progress report.
- **Your eye first.** Anything with a look of its own comes to you as a picture before the work around it is built.
- **As many agents as the narrowest thing can serve.** Work that needs one shared device, app or port no longer gets a crowd of agents queueing for it.
- **Effort at each agent's default**, higher only for data, security, a release, or after a miss.
- **A cosmetic fault gets one round**, then goes on the list for the next version.
- A new option, Watch agents' time, switches the first three off.

## 1.0.0

The first public release: the `/houseflow` skill, its ten agents, the review gate, the progress line, the budget, and Living docs (off until you switch it on).
