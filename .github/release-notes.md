PlastikWorld is an editor for building the worlds that robots are simulated in. A world combines terrain, objects, robots, lights and spawn points, and exports to Gazebo, MuJoCo or Isaac Sim, or to Blender as a GLB. It runs locally, with no account. Free software under the GPL-3.0.

**This is an alpha**, the first public build. Expect rough edges, and keep a copy of any world that matters. Bug reports are welcome in the [issues](https://github.com/Shei-Designs/PlastikWorld/issues).

## What's in it

- **Terrain**: generated from a seed, sculpted with a brush, or imported from a greyscale heightmap or real elevation data (GeoTIFF, or a place by latitude and longitude).
- **Surfaces**: zones on the ground with their own friction and bounce.
- **Parts library**: walls, rooms, ramps, stairs, roads, barriers, trees, rocks, bridges, crates, shelving and more, all generated from editable numbers.
- **Objects and robots from [PlastikCAD](https://github.com/Shei-Designs/PlastikCAD)**: GLB objects, and robots as ROS 2 packages, Gazebo models or MuJoCo models.
- **Demo drive**: a robot can be driven around the world before export, with a keyboard, a gamepad or an on-screen stick.
- **Export**: a self-contained folder for Gazebo (SDF), MuJoCo (MJCF) or Isaac Sim (USDA) with a `run.sh` that starts the simulator, or one GLB for Blender.

## Known limits

- **Isaac Sim exports leave out robots made with current versions of PlastikCAD.** The terrain, objects and lights are exported. PlastikCAD's Isaac Sim export is now a full scene of its own, which PlastikWorld cannot place in a world yet.
- A robot goes to the simulator its package was made for: a ROS 2 package or Gazebo model to Gazebo, a MuJoCo model to MuJoCo.

## Download

| Platform | File to pick |
| --- | --- |
| Windows | `…_x64-setup.exe` (installer) or `…_x64_en-US.msi` |
| macOS, Apple Silicon (M1 and later) | `…_aarch64.dmg` |
| macOS, Intel | `…_x64.dmg` |
| Linux, any distribution | `…_amd64.AppImage` (make it executable, then run it) |
| Debian / Ubuntu | `…_amd64.deb` |
| Fedora / openSUSE | `….x86_64.rpm` |

## First launch

These builds are not code-signed yet, so the operating system will ask before running them.

- **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS:** open the app once, dismiss the warning, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. If macOS reports that the app is damaged, run `xattr -cr "/Applications/PlastikWorld.app"` in Terminal and open it again.
- **Linux:** no extra steps.
