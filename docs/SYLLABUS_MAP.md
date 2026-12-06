# CGVR syllabus map

| Topic | Feature to demonstrate | What to measure or inspect |
|---|---|---|
| Graphics pipeline | Floor displacement and rotation transform members before view projection | Follow one column from solver coordinates to its model matrix and image |
| Vertex and fragment shaders | Float damage attribute, continuous palette, procedural UV cracks | Compare identical geometry at different damage values |
| Viewing, clipping and view volume | X, Y, horizontal and free planes, capped intersections and orthographic plan | Change plane offset and heading, then inspect the cross-section |
| Depth buffer and visible-surface methods | Depth-tested opaque members and dithered transparency for ghosts | Rotate an overlapping ensemble and check occlusion |
| Instancing and level of detail | Shared box geometries, 30 translucent ghost frames, simplified frame toggle | Compare draw calls, triangles and frame times in performance exports |
| Multiple viewports | Before, after mainshock and after aftershock in three scissor regions | Scrub the nominal scene and compare the stage snapshots |
| Event-driven input | Sliders, timeline, keyboard, pointer lock and member picking | Follow the floor selector, WASD and ray intersection |
| Gesture and gyro input | Touch orbit, mouse drag and phone orientation with permission | Verify fallback and compare screen rotations |
| Stereoscopic output | Red–cyan composition and split-screen stereo with eye spacing and convergence | Inspect parallax at the convergence plane and change lens correction |
| VR output without a headset | Walk-through, flashlight, optional stereo and acceleration feedback | Complete the same inspection with a laptop and a phone browser |
