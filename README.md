# Maximo icon animation ✨

Hi there! This started life as a marketing backdrop for IBM Maximo. I wanted the logo to dissolve into glowing dust, stack into a floating "sandwich" of layers, then pull itself back together. It turned out so fun that I built a little studio so you can do it with *any* SVG.

## How it works

Your SVG gets rasterised and split into parts. Those parts become thousands of tiny particles, which a WebGL2 shader moves along a looping timeline. Most sliders are live uniforms, so you see changes instantly.

## Try it

```bash
cd prototype
npm install
npm run dev
```

Open the local URL, drop in an SVG (or use the bundled Maximo one) and play with the controls.

Want the original video versions? Look in `maximo-icon/` and `mas-mobile-icon-animation/`.
