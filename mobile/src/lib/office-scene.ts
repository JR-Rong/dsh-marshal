import {
  CircleGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial,
  OrthographicCamera, Scene, Vector3, WebGLRenderer, type Material, type Texture,
} from 'three'
import { createWorker, uniformColor } from './office-cast.ts'
import { createDesk, createOfficeSpace } from './office-space.ts'
import { placeNameplates, type Nameplate } from './office-labels.ts'
import { createWalk, rowPitch, seatPitch } from './office-walk.ts'
import type { Employee } from './office-team.ts'

type Actor = { person: Employee; pin: HTMLElement }
const portraits = new Map<number, string>()
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const lerp = (a: number, b: number, dt: number) => a + (b - a) * (1 - Math.exp(-dt * 7))

/** One context per visible office. Portraits use the same models, light and renderer. */
export function mountOfficeScene(
  stage: HTMLElement, actors: Actor[], dark: boolean, portrait: (index: number, url: string, color: string) => void,
  cameraChanged: (focus: number) => void, fallback: () => void, columns = 3,
) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')
  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, .1, 100)
  const sun = new DirectionalLight(0xfff0df, 1.62)
  sun.position.set(5, 10, 6)
  scene.add(new HemisphereLight(0xfffbf5, 0xe8d6c5, 2.05), sun)
  const roomWidth = 13 + (columns - 3) * seatPitch
  const rows = Math.ceil(actors.length / columns)
  const last = (rows - 1) * rowPitch
  const space = createOfficeSpace(rows, dark, roomWidth)
  const wall = space.getObjectByName('backdrop')
  const desks = [createDesk(false, dark), createDesk(true, dark)]
  const shadow = new Mesh(new CircleGeometry(.49, 18).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ transparent: true, opacity: .15, color: 0x553727, depthWrite: false }))
  const cast = new Group()
  renderer.setSize(96, 96, false)
  const portraitCam = new OrthographicCamera(-.67, .67, .67, -.67, .1, 10)
  portraitCam.position.set(0, 1.28, 4)
  portraitCam.lookAt(0, 1.03, 0)
  const workers = actors.map(({ person, pin }, i) => {
    const style = (person.seat - 1) % 12
    const worker = createWorker(style)
    if (!portraits.has(style)) {
      scene.add(worker.root)
      renderer.render(scene, portraitCam)
      portraits.set(style, canvas.toDataURL())
    }
    portrait(i, portraits.get(style)!, uniformColor(style))
    const walk = createWalk(i, actors.length, columns, person.mode)
    const desk = desks[Number(person.mode === 'work')].clone()
    desk.position.set(walk.x, 0, walk.z)
    const shade = shadow.clone()
    cast.add(desk, shade, worker.root)
    const label = pin.querySelector('span')!
    const plate = { x: 0, y: 0, width: 0, height: 0, pinX: 0, pinY: 0, anchorY: 0 }
    return { ...worker, pin, label, plate, mode: person.mode, walk, desk, shade, phase: (i * 2.4) % (Math.PI * 2) }
  })
  scene.add(space, cast)
  if (dark) {
    sun.color.set(0xffeddc)
    const sky = scene.children[0] as HemisphereLight
    sky.color.set(0xbacaff)
    sky.groundColor.set(0xc4adb9)
  }
  stage.prepend(canvas)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let width = 1, height = 1, w = 0, aimX = 0, aimZ = last / 2, aimY = .7
  let yaw = .065, targetYaw = yaw, elevation = .83
  let focus = -1, deadline = 0, time = 0
  let raf = 0, lastFrame = 0, visible = true, disposed = false
  let down: { start: number; angle: number; id: number; pin: Element | null } | undefined
  let dragged = false
  const point = new Vector3()
  function syncSize() {
    if (width === stage.clientWidth && height === stage.clientHeight) return
    width = stage.clientWidth
    height = stage.clientHeight
    if (width && height) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(width, height, false)
    }
  }
  // Measure on resize (including font changes), never force DOM layout per frame.
  const controls = stage.querySelector<HTMLElement>('.office-controls')
  const toolbar = { left: 0, bottom: 0 }
  const plates: Nameplate[] = []
  const resize = new ResizeObserver(entries => {
    syncSize()
    if (controls) {
      toolbar.left = controls.offsetLeft
      toolbar.bottom = controls.offsetTop + controls.offsetHeight
    }
    for (const entry of entries) {
      const worker = workers.find(w => w.label === entry.target)
      if (!worker) continue
      worker.plate.width = worker.label.offsetWidth
      worker.plate.height = worker.label.offsetHeight
    }
  })
  resize.observe(stage)
  if (controls) resize.observe(controls)
  for (const { label } of workers) resize.observe(label)
  function moveTo(index: number) {
    focus = index < 0 ? -1 : index % workers.length
    deadline = time + 5
    targetYaw = Math.round(yaw / (2 * Math.PI)) * 2 * Math.PI + (focus < 0 ? .065 : -.32)
    cameraChanged(focus)
  }

  function step(now: number) {
    if (disposed || !visible || document.hidden) return
    raf = requestAnimationFrame(step)
    if (width <= 1 || height <= 1 || now - lastFrame < (reduced.matches ? 180 : 32)) return
    const dt = Math.min((now - lastFrame) / 1000, .1)
    lastFrame = now
    time += dt
    if (focus >= 0 && !down && !reduced.matches && time >= deadline) moveTo(focus + 1)
    const t = reduced.matches ? 0 : time
    for (const [i, worker] of workers.entries()) {
      // A tap should still land on the same walker when the finger lifts.
      if (down?.pin === worker.pin && !dragged) continue
      const { root, pose, mode, shade, walk, phase } = worker
      const motion = walk.advance(mode, dt, reduced.matches)
      root.rotation.y = motion.yaw + (motion.seated || motion.walking ? 0 : Math.sin(t * .8 + phase) * .24)
      root.position.set(motion.x, 0, motion.z)
      shade.position.set(root.position.x, .019, root.position.z)
      const gesture = motion.seated ? 'work' : motion.walking ? 'walk' :
        mode === 'idle' && (focus === i || (t + phase * 3.6) % 20 > 18) ? 'wave' : mode
      pose(t, gesture, phase, motion.stride)
    }
    const target = workers[focus]?.root.position
    const blend = reduced.matches || !w ? 10 : dt
    const angle = targetYaw + (target && !reduced.matches ? (time - deadline + 5) * .12 : 0)
    yaw = lerp(yaw, angle, blend)
    elevation = lerp(elevation, target ? .38 : .83, blend)
    aimX = lerp(aimX, target?.x ?? .25, blend)
    aimZ = lerp(aimZ, target?.z ?? last / 2 - .17, blend)
    aimY = lerp(aimY, target ? .93 : .62, blend)
    const aspect = width / height
    const side = Math.abs(Math.sin(yaw)), front = Math.abs(Math.cos(yaw))
    // Include the top of the window wall and the front edge of the floor.
    const horizontal = columns === 3 ? 12.35 + last * side : roomWidth * front + (last + 9.9) * side + 1.2
    const span = Math.max(horizontal, (((last + 9.9) * front + roomWidth * side) * .74 + 3.15) * aspect)
    w = lerp(w, target ? 5.25 : span, blend)
    camera.left = -w / 2
    camera.right = w / 2
    camera.top = w / aspect / 2
    camera.bottom = -camera.top
    camera.position.set(aimX + 35 * Math.sin(yaw) * Math.cos(elevation), aimY + 35 * Math.sin(elevation),
      aimZ + 35 * Math.cos(yaw) * Math.cos(elevation))
    camera.lookAt(aimX, aimY, aimZ)
    camera.updateProjectionMatrix()
    if (wall) wall.visible = Math.cos(yaw) > .045
    renderer.render(scene, camera)
    plates.length = 0
    for (const [i, { root, pin, plate, label }] of workers.entries()) {
      point.copy(root.position)
      point.y = 1.12
      point.project(camera)
      const x = Math.round((point.x + 1) * width / 2), y = Math.round((1 - point.y) * height / 2)
      const hide = x < 5 || x > width - 5 || y < 31 || y > height - 5 || (focus >= 0 && focus !== i)
      pin.hidden = hide
      if (hide) continue
      pin.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`
      pin.style.zIndex = String(100 - Math.round(point.z * 90))
      pin.classList.toggle('visiting', i === focus)
      if (focus >= 0) { label.style.translate = ''; continue }
      plate.x = plate.pinX = x
      plate.pinY = y
      // Large canvases need more room for hats above the projected centre.
      plate.anchorY = y - 12 - plate.height / 2
      plate.y = plate.anchorY - clamp(width / w * .48 - 10, 0, 32)
      plates.push(plate)
    }
    if (focus >= 0) return
    placeNameplates(plates, width, toolbar, height)
    for (const { pin, label, plate } of workers) {
      if (pin.hidden) continue
      const dx = Math.round(plate.x - plate.pinX)
      const dy = Math.round(plate.y - plate.anchorY)
      label.style.translate = dx || dy ? dx + 'px ' + dy + 'px' : ''
    }
  }

  const observe = new IntersectionObserver(entries => {
    // Reattaching the same stage during a Hub refresh can batch both exit and
    // re-entry into one notification. Only its last entry describes this frame.
    visible = entries[entries.length - 1].isIntersecting
    resume()
  })
  observe.observe(stage)
  function resume() {
    cancelAnimationFrame(raf)
    if (!disposed && !document.hidden && visible) raf = requestAnimationFrame(step)
  }
  function selectCamera(index: number) {
    // An actual tap also recovers animation after an Android WebView suspension.
    visible = true
    syncSize()
    moveTo(index)
    resume()
  }
  const controller = new AbortController()
  const opts = { signal: controller.signal }
  document.addEventListener('visibilitychange', resume, opts)
  canvas.addEventListener('webglcontextlost', fallback, opts)
  stage.addEventListener('pointerdown', e => {
    const target = e.target as Element
    if (!e.isPrimary || target.closest('.office-controls')) return
    down = { start: e.clientX, angle: targetYaw, id: e.pointerId, pin: target.closest('.office-pin') }
    dragged = false
  }, opts)
  stage.addEventListener('pointermove', e => {
    if (e.pointerId !== down?.id) return
    const dx = e.clientX - down.start
    if (Math.abs(dx) < 6 && !dragged) return
    if (!dragged) stage.setPointerCapture(e.pointerId)
    dragged = true
    targetYaw = down.angle - dx * 5 / width
  }, opts)
  const release = (e: PointerEvent) => { if (e.pointerId === down?.id) down = undefined }
  window.addEventListener('pointerup', release, { ...opts, capture: true })
  window.addEventListener('pointercancel', release, { ...opts, capture: true })
  window.addEventListener('blur', () => { down = undefined }, opts)
  stage.addEventListener('click', e => {
    if (dragged && e.detail && !(e.target as Element).closest('.office-controls')) e.stopPropagation()
  }, { ...opts, capture: true })
  resume()
  return {
    // Activity changes must not reset the camera, other walkers or WebGL.
    updateActivity(members: Pick<Employee, 'mode'>[]) {
      workers.forEach((worker, index) => {
        const mode = members[index].mode
        if ((worker.mode === 'work') !== (mode === 'work')) {
          cast.remove(worker.desk)
          worker.desk = desks[Number(mode === 'work')].clone()
          worker.desk.position.set(worker.walk.x, 0, worker.walk.z)
          cast.add(worker.desk)
        }
        worker.mode = mode
      })
    },
    overview: () => selectCamera(-1),
    patrol: () => selectCamera(focus + 1),
    dispose() {
      disposed = true
      cancelAnimationFrame(raf)
      controller.abort()
      observe.disconnect()
      resize.disconnect()
      const materials = new Set<Material & { map?: Texture | null }>()
      const geometries = new Set<Mesh['geometry']>()
      scene.add(...desks)
      scene.traverse(o => {
        if (o instanceof Mesh) {
          geometries.add(o.geometry)
          for (const material of [o.material].flat()) materials.add(material)
        }
      })
      geometries.forEach(g => g.dispose())
      materials.forEach(m => { m.map?.dispose(); m.dispose() })
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
