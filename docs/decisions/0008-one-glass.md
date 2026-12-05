# 0008. One glass for the whole app, and colours per space

Date: 2026-11-17. Status: accepted; being built. It comes from a study of five glasses, and
replaces the earlier choice among several materials.

The requirement, after the five glasses were compared: glass 5 is the base. Its lamps glow too
much, so what glows does so as in glass 3. The highest transparency may go further. The home
screen's title must read more easily. The texture is fixed for the whole app; a user chooses
the colour, day or night, and the transparency, and the terminal looks basically the same (no
choice of whether it follows the app's colour). From the chosen colour, the colour of
notifications and the accents are worked out automatically so that they read well (they can
still be set by hand). So the colours are one main colour and a few accent colours chosen
automatically, as many as the system needs. These colours belong to each space, so the settings
change with the space.

And before the remaining features: the design is made solid first, and every screen is checked
for bugs, before going on.

## 1. The decisions

1. **One texture, everywhere.** The study's fifth glass, Lantern Glass, is the app's only look:
   one sheet of frosted glass with the frost's grain, dyed with the colour, over the blur macOS
   draws behind the window. It reaches every surface the chrome page draws: the sidebar, the
   agent's side (the desk, a conversation, its requests, the harbor), the terminal, the editor,
   the board, Settings and every panel. Web pages stay what they are (native views, opaque).
2. **Its lights are Liquid's.** The lamps of Lantern Glass glow too much: what glows does so as in
   the study's third glass, Liquid. The mark of the work and the mark of what waits carry a soft
   glow of their own colour; nothing spills light under words.
3. **A user chooses three things**: the colour, Day or Night (or what the system says), and how
   much shows through. The other materials (Flat, Zaratsu, Aoyaki, Urushi, Mizukagami, Usurai,
   Frost, Liquid Glass), the light that follows the pointer and the Window blur switch go.
4. **More can show through**: the setting reaches 100 % (it stopped at 80 %).
5. **The terminal is the same glass**, always in the colour of the space; the choice of
   following the app's colour goes.
6. **One main colour, and the colours of meaning made from it.** Mozel's interface uses three
   meanings besides the main colour, counted in its stylesheets on 2026-11-17:
   - the accent: the work in progress, the selected row, focus, links (123 uses);
   - attention: what waits for the user, notifications, counts (21);
   - what cannot be undone: the button and sign of a question that destroys (5).

   Each is made from the main colour by default ("Auto"), chosen so that it reads on the glass
   and stands apart from the main colour and from the other two, and each can be set by hand.
   The terminal's sixteen colours are made the same way and are not offered as choices.
7. **Per space.** A space's colours (the main colour and the three) are its own; Settings ›
   Appearance shows and changes those of the space in front. Day or Night and how much shows
   through are the app's.
8. **The home screen's title reads better.**
9. **Before any feature**: every screen is checked for faults, in both appearances.

## 2. How the requirement was read

- "What glows does so as in glass 3" is read as "the way design 3 (Liquid) glows", the designs
  being numbered 1 to 5 in the study.
- "The highest transparency" is read as the top of the setting; it becomes 100 %. The setting opens the glass
  as Lantern Glass did (1 − share × 0.6 of it stays by night), carried on to the whole: at 100 %,
  40 % of the glass stays by night and 35 % by day, which is as far as every word keeps 4.5 to 1
  over the worst desktop (white by night, black by day). Beyond that, what macOS's own material
  lets through (about 46 % of the desktop's contrast) is the limit; another material of
  macOS's (`hud`) would let more through by night and is not used.
- Day or Night and how much shows through are read as the app's, not each space's.
- More contrast is not a setting of Mozel's: when macOS is asked for it (Accessibility ›
  Display › Increase contrast), the glass gives way to the flat colour the chrome has always had,
  as macOS's own glass turns plain then.

## 3. What follows

- Words keep 4.5 to 1 at every share, over the darkest and the lightest ground macOS draws
  behind the window: what the glass keeps at the whole is set by that, and past the share Mozel
  starts with a soft shade gathers under the words (Apple's glass deepens its shadows over text)
  and, by night, the words whiten. The contrast tests read the sidebar and a conversation at
  60, 80 and 100 %, and Settings at 60 and 100 %.
- A settings file that holds a material, a light or Window blur keeps nothing of them, and its
  share starts at the default: it was on another scale (each material opened its own way).
- Where macOS cannot blur (Windows, Linux) or the system asks for less transparency, the same
  glass stands on its solid ground, as the materials did.

## 4. The seventh design's glass, and more of the desktop (2026-11-17, later)

Seen over a real desktop, the glass was set beside the seventh design of the ADE study (Glass,
"an aurora behind lit glass"), and the requirement became: a more metallic glass, like that
design, and still more transparency.

A band of light and then a brushed texture were tried first and rejected: the soft diagonal
band stood out, and the look was to be that design's own, not a texture added to it.

- **The glass is the study's own, with nothing added.** An aurora of the space's accent in two
  soft pools, near the top right and at the bottom left, where the study has them, drawn at the
  share the study's panels let through; under it the glass a shade deeper, as the study's ground
  is its darkest colour mixed with black. The grain chosen with Lantern Glass stays. Left out of
  the study: its cone of light (its point stood in the middle of a conversation). Taken out of
  the earlier tries: the band of light, the brushed lines, the light from above.
- **What is raised catches the light along its top**: the field, a question's card and your own
  words carry a lit top edge and a soft shadow (the study's slab of lit glass).
- **One sheet.** The study's stage floats as a panel with a lit rim; here the sidebar and the stage
  stay one sheet, as required earlier the same day (no seam between them); one sheet, as it is,
  was chosen over the study's floating stage.
- **More shows through.** Up to the share Mozel starts with (60 %) the glass opens as before; from
  there it opens on to 85 % of the desktop at the whole (it stopped at 60 % by night, 65 % by day).
  The aurora gives way as it opens, the shade under words is deeper, the glass a shade deeper by
  night and veiled in white by day, so that every word keeps 4.5 to 1 over the worst desktop.
