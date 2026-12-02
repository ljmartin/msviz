# molstar viz

a visualizer using molstar, with a text input for loading structures, selection commands, showing/hiding representations, and structure superposition.

this was an experiment to test out Claude Fable. It's not intended for anyone to actually use except for fun.

live at https://ljmartin.github.io/msviz/

## Usage

Click **Upload structure** to open a local CIF/mmCIF, PDB, or SDF file. Files are read in your browser. Each file adds a model with its own colour; the first model/compound in each file is used. You can select multiple files or upload them one at a time.

Every subsequent upload is automatically superposed onto the first loaded model, including a model loaded with a `load` command. Polymers are fitted by sequence using the best matching chain pair. Small molecules are fitted by corresponding heavy atoms in file order (at least three, with matching counts and elements; atom order must represent the same correspondence). The log reports the RMSD. If a pair cannot be fitted, both remain loaded at their original coordinates with an explanation. Uploaded models support the usual commands via their `#` number, such as `show sticks #2` or `close #1`.

Type commands into the box under the viewer. After clicking or rotating the structure, press **Enter** to return to the command box; this keeps any draft without running it. In the box, Enter runs commands, Shift+Enter adds a line, and Up/Down recall earlier commands. Buttons, sliders and other form controls keep their normal keyboard behaviour. `help` prints the reference below.

Use the **Upload** and **Log** toggles beside the command input to collapse either panel and give the viewer more space. The command input stays visible, and a red **Log** toggle flags a new error while the log is hidden.

```
Commands (separate with ; or newlines, keywords are case-insensitive)

  load <PDBID> [as <alias>]            fetch a structure from RCSB
  select <selection> | select clear    set the current selection
  show <repr> [selection]              also: show <selection> <repr>
  hide [repr] [selection]              no repr hides every representation
  color <name|#hex> [selection]        also: color <selection> <color>
  color byhet [selection]              undo colouring on non-carbon atoms (back to element colours)
  color default [selection]            undo colouring on every atom
  transparency <0-100> [selection] [repr|all]   surfaces unless a repr is named; 0 is opaque
  align <mobile> to <reference> [method=sequence|tmalign|sifts|superpose]
  focus [selection]                    centre the camera
  close [model]                        remove one model, or all of them
  rock | spin | stop                   camera motion (off by default); also rock off, spin off
  camera [px,py,pz tx,ty,tz ux,uy,uz r]  print the current view, or restore one
  preset [default|illustrative|toon|studio]  rendering style; no name lists presets
  link                                 a URL that replays this session, including the current view

Representations
  cartoon  surface  ball-and-stick (sticks, atoms)  spacefill (vdw, spheres)  ribbon
  interactions (contacts)              non-covalent contacts involving the selection:
                                       H-bonds, ionic, pi-stacking, cation-pi, halogen,
                                       hydrophobic, metal; within one model

Selections (show/hide/color without one use the current selection, else everything)
  chain A residues 10-50 atoms CA      keyword form; add "model <id|alias>"
  #1/A:10-50@CA   /A,B   :HEM   @CA    ChimeraX form; #<number|alias>
  all  sel  protein  nucleic  polymer  ligand  solvent  ions  backbone  sidechain
  C  N  Fe   element C,N   @C*  @H?    elements (capitalised as shown); atom-name wildcards
  a & b   a | b   ~a   (a)             intersection, union, negation, grouping
  ligand :< 5     ligand @< 5          whole residues / atoms within 5 Å
```

## Examples

A ligand in its pocket, with the contacts it makes (1X7A, ligand `298`):

```
load 1X7A
hide
show cartoon
show sticks :298 :< 5
color salmon :298 & C
show interactions :298
focus :298
```

A see-through surface with the pocket residues picked out via the current selection:

```
load 1X7A
show surface protein
transparency 70
select :298 :< 6
show sticks sel
color gold sel & C
select clear
focus :298
```

One chain of a two-chain entry, with the ligand as spheres (4MBS, ligand `MRV`):

```
load 4MBS
hide
show cartoon /A
color steelblue /A
show spacefill :MRV
show sticks :MRV :< 4.5 & sidechain
show interactions :MRV
focus :MRV
```

Coloured everything by accident? `color byhet` puts the heteroatoms back to element colours and leaves the carbons alone:

```
color salmon :MRV :< 5
color byhet :MRV :< 5
```

Superposing two structures:

```
load 4HHB
load 1HHO as oxy
align oxy to 4HHB method=tmalign
```

## Rendering presets

`preset` lists the styles and reports the active one. Apply a style with `preset illustrative`, for example, and return to the original look with `preset default`.

| Preset | Appearance |
| --- | --- |
| `default` | Original dark background, perspective camera, smooth lighting and ambient occlusion. |
| `illustrative` | Flat colours, thin black outlines, ambient occlusion, white background and orthographic projection. |
| `toon` | Three bands of cel shading with black outlines, a white background and orthographic projection. |
| `studio` | Smooth lighting with a fill light, ambient occlusion, a pale background and orthographic projection; no outlines. |

Presets apply to all models, including structures uploaded or representations added later. They preserve atom visibility, representation choices, colours, transparency, selection and superposition. Camera orientation stays the same, although changing projection can change the apparent framing. The active preset survives closing models and is included in share links.

For a view reminiscent of a Goodsell molecular illustration, try space-filling atoms with the illustrative style:

```
load 4HHB
hide all
show spacefill ~solvent
preset illustrative
```

For an outlined ribbon view instead, keep the default cartoon representation and run `preset illustrative`. Here, *cartoon* is a molecular representation (a ribbon along the protein backbone); *toon* is a shading style that also works on spheres, sticks and surfaces.

The illustrative rendering recipe follows [Burette's viewer](https://github.com/SergeiNikolenko/Burette/blob/main/PreviewExtension/Web/viewer.js): representation-level `ignoreLight: true`, outline scale `1` and threshold `0.33`, black contours, ambient occlusion with radius parameter `5`, bias `0.8` and `32` samples, and shadows off. Our white background and orthographic camera are additions. Mol*'s occlusion radius parameter is logarithmic, not a radius of 5 Å. Transparent geometry is included in the outlines.

Other available Mol* controls include outline colour and thickness, fog, perspective/orthographic projection, light positions and intensity, material roughness/metalness, `celShaded` and the number of shading bands. Mol* also has an `illustrative` colour theme with lighter carbons, explicitly inspired by Goodsell; these presets keep the app's existing colours so colouring commands continue to behave consistently. This is a starting point for that visual style, not an exact reproduction of a hand-painted illustration.

## Visual controls (experimental branch)

The **Style** button beside the command input opens or collapses a live settings sidebar. Choose a starting preset, then adjust shading, outline thickness/threshold/colour, ambient occlusion, lighting, material roughness/metalness, projection, background and fog. Values update as you drag. Lighting and material sliders are disabled in flat shading because that style ignores them; choose Smooth or Cel to experiment with those controls.

**Reset** restores the selected preset. Settings apply to all models and carry over to newly uploaded structures and newly shown representations. Your last settings are remembered in this browser. **Copy settings** copies JSON you can paste into a chat; **Download** saves a settings file, and **Load settings** restores it. These files contain appearance settings only, so your molecular coordinates are not included.

Generated share links include the current appearance in a `look` URL parameter. An explicitly shared view takes priority over remembered settings. Local structure uploads still require the original files.

## Sharing a view

`link` prints a URL (and copies it to the clipboard) that replays the session and restores the camera. Commands can also be written into a URL by hand with `?cmd=`, writing `&` as `%26`:

Sessions involving local uploads cannot be shared with `link`, since the URL does not contain the files. Use `close` to start a fresh session before creating a command-only link.

https://ljmartin.github.io/msviz/?cmd=load+1X7A;+hide;+show+cartoon;+show+sticks+:298+:%3C+5;+color+salmon+:298+%26+C;+show+interactions+:298;+focus+:298

## Development

```
npm install
npm run dev        # local dev server
npm test           # parser, selection and alignment tests (Node, no browser)
npm run build      # static site in dist/
```
