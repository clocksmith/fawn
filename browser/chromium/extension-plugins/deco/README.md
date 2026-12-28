# Private Deco room agent

The standalone room server in `hatch/fawn` imports `agent.mjs` from this directory.
The Fawn call extension has no connection to these tools. Its popup controls camera
effects and voice in Meet and Zoom.

The agent uses Claude Code on this Mac. It can use Deco Mesh and read GitHub.
Anyone heard by the private room microphone can request changes. The words
and tool results go to Claude. Keep the private room off when others should
have no access.

Run the local tests from this directory with `node --test agent.test.mjs deco.test.mjs`.
