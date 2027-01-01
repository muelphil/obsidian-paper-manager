import { withBase } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { h } from "vue";
import "./style.css";

export default {
    extends: DefaultTheme,
    Layout: () =>
        h(DefaultTheme.Layout, null, {
            "home-features-before": () =>
                h("div", { class: "home-shot" }, h("img", { src: withBase("/screenshots/table.png"), alt: "The paper table in Obsidian", width: 1780, height: 711 })),
        }),
};
