import "@fontsource-variable/inter/wght.css";
import { mount } from "svelte";
import "./app.css";

const local =
  document
    .querySelector('meta[name="video-flow-mode"]')
    ?.getAttribute("content") === "local";
const component = local
  ? import("./LocalQueue.svelte")
  : import("./App.svelte");
void component.then(({ default: App }) =>
  mount(App, { target: document.getElementById("app")! }),
);
