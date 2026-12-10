# React example

The viewer, the display handles and the interaction tools of `zenoh-ros-web` used from React: `useViewer` creates a viewer on a
canvas when the component mounts and disposes it when it unmounts, the checkboxes add and remove displays through the viewer's
handles, and the buttons select a tool. The package has its own dependencies (`react`, `react-dom`); nothing in the library or in
`apps/viz` depends on it.

```
pixi run build                          # the library (the example imports its package)
cd examples/react && npm install
npm run dev                             # http://localhost:5173/?router=ws://127.0.0.1:7492
npm run build && npm run typecheck
```

The router needs a `ws/` listener (`pixi run router`, see the [README](../../README.md)). Displays are listed in `src/App.tsx`.
