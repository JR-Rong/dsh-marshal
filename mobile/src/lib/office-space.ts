import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const turn = Math.PI * 2
type Point = [number, number, number]

const maple = (dark: boolean) => dark ? 0xb99277 : 0xe8c59f
const porcelain = 0xfffcf4

// 烘焙固定家具，所有零件共用一个顶点色网格；按物体在地面的接触面铺软阴影。
class Furniture {
  private pieces: THREE.BufferGeometry[] = []
  private shadows: THREE.BufferGeometry[] = []

  private piece(geometry: THREE.BufferGeometry, color: number, at: Point, [rx, ry, rz]: Point) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    const tint = new THREE.Color(color)
    const colors = new Float32Array(g.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.deleteAttribute('uv')
    if (rx) g.rotateX(rx)
    if (ry) g.rotateY(ry)
    if (rz) g.rotateZ(rz)
    this.pieces.push(g.translate(...at))
  }

  box(color: number, at: Point, size: Point, radius = 0, rotate: Point = [0, 0, 0]) {
    this.piece(radius ? new RoundedBoxGeometry(...size, 1, radius) : new THREE.BoxGeometry(...size), color, at, rotate)
  }

  cylinder(color: number, at: Point, radius: number, height: number, base = radius, rotate: Point = [0, 0, 0]) {
    this.piece(new THREE.CylinderGeometry(radius, base, height, radius > .35 ? 36 : 12), color, at, rotate)
  }

  oval(color: number, at: Point, size: Point, tilt = 0) {
    this.piece(new THREE.SphereGeometry(1, 10, 7).scale(...size), color, at, [0, 0, tilt])
  }

  shade(x: number, y: number, z: number, rx: number, rz: number, alpha: number) {
    const g = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2).scale(rx, 1, rz).translate(x, y, z)
    const colors = new Float32Array(g.attributes.position.count * 4)
    colors[3] = alpha
    g.setAttribute('color', new THREE.BufferAttribute(colors, 4))
    this.shadows.push(g)
  }

  finish(parent: THREE.Group) {
    const mesh = new THREE.Mesh(mergeGeometries(this.pieces), new THREE.MeshLambertMaterial({ vertexColors: true }))
    parent.add(mesh)
    if (this.shadows.length) {
      const contact = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })
      parent.add(new THREE.Mesh(mergeGeometries(this.shadows), contact))
    }
  }
}

function painting(w: number, h: number, width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  paint(ctx)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map }))
}

// 屋外天际线是一张本地生成的窗景，整片玻璃共用，并不依赖外部图像或网络。
function skyline(dark: boolean, span: number) {
  const pixels = Math.round(1024 * span / 7.75)
  const sunX = Math.round(.71 * pixels)
  return painting(span, 2.55, pixels, 256, ctx => {
    ctx.scale(1, 256 / 336)
    const sky = ctx.createLinearGradient(0, 0, 0, 336)
    sky.addColorStop(0, dark ? '#142240' : '#85c4ed')
    sky.addColorStop(.63, dark ? '#4a6591' : '#ffe9cc')
    sky.addColorStop(1, dark ? '#d39a87' : '#f8c6a5')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, pixels, 336)
    const glow = ctx.createRadialGradient(sunX, 135, 43, sunX, 135, 185)
    glow.addColorStop(0, dark ? '#dceeff75' : '#fff9cfbc')
    glow.addColorStop(1, dark ? '#bddbff00' : '#ffe5b500')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, pixels, 336)
    ctx.fillStyle = dark ? '#f2f7ff' : '#fffad8'
    ctx.beginPath()
    ctx.arc(sunX, 135, 43, 0, turn)
    ctx.fill()
    ctx.fillStyle = dark ? '#ffffff8c' : '#fffce6b0'
    if (dark) {
      for (let i = 0; i < pixels / 15; i++) ctx.fillRect(i * 163 % pixels, i * i * 3 % 151, 3, 3)
    } else {
      for (const [x, y] of [[pixels * .16, 67], [pixels * .5, 111], [pixels * .93, 60]]) {
        for (const shift of [-44, 0, 42]) {
          ctx.beginPath()
          ctx.ellipse(x + shift, y + Math.abs(shift) / 5, 49, shift ? 12 : 19, 0, 0, turn)
          ctx.fill()
        }
      }
    }
    for (let layer = 0; layer < 3; layer++) {
      ctx.fillStyle = (dark ? ['#465777', '#314666', '#1f304e'] : ['#dbbfb5', '#b1bccc', '#809bb2'])[layer]
      for (let i = 0, x = -15; x < pixels; i++) {
        const w = 30 + (i * 23 + layer * 13) % 49
        const y = 160 + layer * 43 + (i * 57 + layer * 19) % 72 - (i % 7 === 4 ? 60 : 0)
        ctx.fillRect(x, y, w, 336 - y)
        if (i % 3 === 1) ctx.fillRect(x + 9, y - 14, w - 20, 15)
        if (layer) {
          ctx.save()
          ctx.fillStyle = dark ? (layer === 1 ? '#bedcfc94' : '#ffe7b6df') : '#fff7e09c'
          for (let dx = 6; dx < w - 7; dx += 13) {
            for (let dy = y + 9; dy < 336; dy += 16) {
              if ((dx + dy + i) % 5 < 2) ctx.fillRect(x + dx, dy, 6, 8)
            }
          }
          ctx.restore()
        }
        x += w + 2
      }
    }
  })
}

function floor(width: number, length: number, dark: boolean) {
  const plane = painting(width, length, 1024, 1024, ctx => {
    ctx.scale(1024 / width, 1024 / length)
    ctx.fillStyle = dark ? '#333d4d' : '#d5c7b8'
    ctx.fillRect(0, 0, width, length)
    const colors = dark ? ['#424e61', '#445063', '#404c5e'] : ['#eee5d8', '#f2eadd', '#f0e7db']
    for (let i = 0; i < length / .57; i++) {
      for (let j = -1; j < width / 3.8; j++) {
        ctx.fillStyle = colors[(i + j + 1) % 3]
        ctx.fillRect(j * 3.8 + (i * 1.55) % 3.8, i * .57, 3.79, .562)
      }
    }
    const shade = ctx.createLinearGradient(0, 0, 0, 2.3)
    shade.addColorStop(0, dark ? '#0e1528a8' : '#6e523a58')
    shade.addColorStop(1, '#40291a00')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, width, 2.3)
    // Bake the pools of lamplight and soft window reflections into the floor map.
    for (const x of [1.35, width - 1.35]) {
      const warm = ctx.createRadialGradient(x, 1, 0, x, 1, 3.8)
      warm.addColorStop(0, dark ? '#ffb56b67' : '#fff8ded0')
      warm.addColorStop(1, '#ffc78900')
      ctx.fillStyle = warm
      ctx.fillRect(0, 0, width, 5)
    }
    const sun = ctx.createLinearGradient(0, 0, 0, 8)
    sun.addColorStop(0, dark ? '#a8caff36' : '#fffbe8cb')
    sun.addColorStop(1, dark ? '#a8caff00' : '#fff2c600')
    ctx.fillStyle = sun
    ctx.transform(1, 0, -.36, 1, 0, 0)
    for (let x = 2.85; x < width - 2.5; x += 1.93) ctx.fillRect(x, .95, 1.8, 7)
  })
  plane.rotation.x = -Math.PI / 2
  plane.position.z = length / 2 - 4
  return plane
}

function plant(b: Furniture, x: number, z: number, y = 0, s = 1) {
  b.shade(x, y + .008, z, .72 * s, .59 * s, .33)
  b.cylinder(0xd5b296, [x, y + .26 * s, z], .34 * s, .52 * s, .26 * s)
  b.cylinder(0xf2dcc0, [x, y + .49 * s, z], .37 * s, .1 * s)
  b.cylinder(0x684735, [x, y + .54 * s, z], .31 * s, .02 * s)
  b.cylinder(0x866148, [x, y + .86 * s, z], .055 * s, .8 * s)
  for (const [dx, dy, dz, color] of [[0, 1.48, -.05, 0x88b997], [-.26, 1.24, 0, 0x57987c], [.29, 1.19, .12, 0xa3c58b], [-.09, 1, .24, 0x407d68]]) {
    b.oval(color, [x + dx * s, y + dy * s, z + dz * s], [.245 * s, .58 * s, .215 * s], -dx * 3)
  }
}

function backdrop(dark: boolean, width: number) {
  const sideOffset = (width - 13) / 2
  const windowWidth = width - 5.25
  const group = new THREE.Group()
  group.name = 'backdrop'
  const b = new Furniture()
  const trim = dark ? 0x687e98 : 0xfffef6
  const wall = dark ? 0x3d506b : 0xeae8e4
  b.box(wall, [0, 1.88, -4.14], [width, 3.95, .28], .07)
  b.box(trim, [0, .18, -3.92], [width, .36, .18])
  b.box(trim, [0, 2.2, -3.93], [windowWidth + .32, 2.82, .17], .04)
  const view = skyline(dark, windowWidth)
  view.position.set(0, 2.2, -3.83)
  group.add(view)
  const panes = Math.round(windowWidth / 1.94)
  for (let i = 1; i < panes; i++) {
    b.box(trim, [windowWidth * (i / panes - .5), 2.2, -3.77], [.104, 2.65, .14])
  }
  b.box(trim, [0, .87, -3.77], [windowWidth + .49, .14, .47], .033)
  // 左边的挂钟与右边的吧台层板。
  b.cylinder(0x385366, [-sideOffset - 5.15, 2.83, -3.9], .59, .2, .59, [Math.PI / 2, 0, 0])
  b.cylinder(0xfff9e5, [-sideOffset - 5.15, 2.83, -3.78], .5, .05, .5, [Math.PI / 2, 0, 0])
  b.box(0x26474e, [-sideOffset - 5.235, 2.91, -3.74], [.06, .27, .035], 0, [0, 0, .83])
  b.box(0x26474e, [-sideOffset - 4.996, 2.96, -3.74], [.06, .42, .035], 0, [0, 0, -.89])
  b.box(maple(dark), [sideOffset + 5.18, 2.24, -3.75], [1.85, .1, .42])
  plant(b, sideOffset + 5.71, -3.7, 2.31, .49)
  for (let i = 0; i < 3; i++) b.cylinder([0x87a7a4, porcelain, 0xe1b186][i], [sideOffset + 4.56 + i * .29, 2.46, -3.71], .12, .33)
  for (const side of [-1, 1]) {
    const x = side * (sideOffset + 4.35)
    b.box(0xb49269, [x, 2.91, -3.84], [.14, .08, .33])
    b.cylinder(0xb49269, [x, 2.91, -3.7], .135, .09)
    b.oval(0xffe3b0, [x, 3.08, -3.7], [.16, .16, .16])
  }
  b.finish(group)
  return group
}

function amenities(b: Furniture, dark: boolean, sideOffset: number) {
  const wood = maple(dark)
  const cream = dark ? 0x9cabb8 : porcelain
  b.box(wood, [-sideOffset - 5.14, .85, -3.47], [1.94, 1.68, .73], .055)
  for (let row = 0; row < 2; row++) {
    const y = .16 + .76 * row
    b.box(0x96674a, [-sideOffset - 5.14, y + .33, -3.1], [1.71, .66, .048])
    for (let i = 0; i < 8; i++) {
      const color = [0x506c86, 0xcd9377, 0xf2e9d9, 0x89ae9e, 0xeac496][(row + i) % 5]
      const h = .39 + .06 * ((i * 7 + row) % 4)
      b.box(color, [-sideOffset - 5.85 + i * .197, y + h / 2, -3.04], [.17, h, .22])
    }
    b.box(wood, [-sideOffset - 5.14, y - .04, -3.02], [1.94, .1, .26])
  }
  b.box(0x799a9a, [sideOffset + 5.14, .53, -3.42], [1.94, 1.06, .84], .04)
  b.box(wood, [sideOffset + 5.14, 1.1, -3.42], [2.05, .12, .97], .04)
  b.box(0x2e3c44, [sideOffset + 4.84, 1.53, -3.4], [.87, .78, .67], .08)
  b.box(cream, [sideOffset + 4.84, 1.78, -3.05], [.85, .27, .2], .05)
  b.cylinder(0xffddb2, [sideOffset + 4.84, 1.33, -3.01], .13, .24)
  b.cylinder(0xa2c6be, [sideOffset + 5.64, 1.41, -3.37], .21, .49)
  b.cylinder(cream, [sideOffset + 5.64, 1.68, -3.37], .22, .07)
  for (const side of [-1, 1]) {
    b.shade(side * (sideOffset + 5.14), .008, -3.32, 1.55, .95, .44)
    plant(b, side * (sideOffset + 5.82), -1.72, 0, side === 1 ? 1.14 : .92)
  }
}

function meeting(b: Furniture, z: number, dark: boolean, sideOffset: number) {
  b.cylinder(dark ? 0x425e76 : 0x9eb8c8, [0, .012, z], 1.84, .024)
  b.cylinder(dark ? 0x557790 : 0xc6d9de, [0, .028, z], 1.76, .013)
  b.shade(0, .039, z, 1.38, 1.35, .35)
  b.cylinder(0x865333, [0, .43, z], .24, .79, .45)
  b.cylinder(maple(dark), [0, .82, z], 1.06, .13)
  for (let i = 0; i < 6; i++) {
    const a = (i + .5) * turn / 6
    const x = 1.53 * Math.cos(a), p = z + 1.53 * Math.sin(a)
    b.shade(x, .042, p, .44, .44, .36)
    b.cylinder(0xb98964, [x, .24, p], .14, .42, .2)
    b.cylinder(i % 3 ? 0x5d928a : 0xeab478, [x, .46, p], .31, .14)
  }
  plant(b, 0, z, .896, .32)
  for (const side of [-1, 1]) {
    b.box(0xfff8ed, [side * .6, .904, z - side * .14], [.4, .025, .55], 0, [0, side * .34, 0])
  }
  for (const side of [-1, 1]) plant(b, side * (sideOffset + 5.72), z + .73, 0, side === 1 ? .94 : 1.15)
}

export function createOfficeSpace(rows: number, dark: boolean, width = 13): THREE.Group {
  const sideOffset = (width - 13) / 2
  const room = new THREE.Group()
  const last = (Math.max(1, rows) - 1) * 3.4
  const length = last + 9.6
  const b = new Furniture()
  b.box(dark ? 0x354358 : 0xdbc9b5, [0, -.19, length / 2 - 4], [width, .37, length], .09)
  amenities(b, dark, sideOffset)
  meeting(b, last + 3.75, dark, sideOffset)
  b.finish(room)
  // A baked contact shadow under the plinth avoids a floating cutout on wide screens.
  const base = painting(width + 3, length + 3, Math.round((width + 3) * 20), 448, ctx => {
    ctx.fillStyle = dark ? '#1b2433' : '#ab9583'
    ctx.shadowBlur = 18
    ctx.shadowColor = dark ? '#000a' : '#1a294344'
    ctx.fillRect(30, 448 * 1.5 / (length + 3), width * 20, 448 * length / (length + 3))
  })
  base.material.transparent = true
  base.material.depthWrite = false
  base.rotation.x = -Math.PI / 2
  base.position.set(0, -.39, length / 2 - 4)
  room.add(base, floor(width, length, dark), backdrop(dark, width))
  return room
}

// 工位原点与角色脚底重合，正面为 +Z。空闲和忙碌时共用同一组尺寸。
export function createDesk(active: boolean, dark: boolean): THREE.Group {
  const desk = new THREE.Group()
  const b = new Furniture()
  const oak = maple(dark)
  const paper = dark ? 0x8d9eb5 : 0xfdfcf8
  const sage = active ? 0x508d85 : 0x749e94
  const metal = dark ? 0x45576c : 0x798e9c
  if (active) {
    b.cylinder(dark ? 0x699bbc : 0x79a6c6, [0, .013, .38], 1.24, .024)
    b.cylinder(dark ? 0x466885 : 0xcadfeb, [0, .027, .38], 1.19, .012)
  }
  b.shade(-.09, .039, .84, 1.66, .93, .34)
  b.shade(0, .04, -.01, .82, .65, .32)
  b.cylinder(metal, [0, .25, 0], .07, .31)
  for (let i = 0; i < 5; i++) {
    const a = i * turn / 5
    b.box(metal, [.2 * Math.sin(a), .12, .2 * Math.cos(a)], [.07, .07, .4], 0, [0, a, 0])
    b.cylinder(metal, [.39 * Math.sin(a), .085, .39 * Math.cos(a)], .064, .12)
  }
  b.box(sage, [0, .396, 0], [.83, .13, .76], .06)
  b.box(sage, [0, .77, -.395], [.85, .87, .14], .07, [-.12, 0, 0])

  b.box(oak, [0, .75, .915], [2.36, .116, .91], .049)
  b.box(paper, [-.98, .36, .915], [.13, .7, .77], .036)
  b.box(paper, [.83, .36, .915], [.55, .7, .78], .044)
  for (const y of [.28, .56]) b.box(metal, [.83, y, 1.312], [.21, .038, .034])
  b.shade(.83, .04, .92, .59, .74, .35)
  b.shade(-.98, .04, .92, .38, .76, .32)

  // 向左偏移的显示器让正视视角能看见角色，背面的小叶片徽标与待机灯可独立辨认。
  b.box(metal, [-.67, .832, 1.09], [.48, .046, .3], .022)
  b.box(metal, [-.67, .985, 1.17], [.095, .30, .09])
  b.box(metal, [-.67, 1.27, 1.08], [.96, .65, .105], .05)
  b.box(paper, [-.67, 1.27, 1.14], [.9, .58, .048], .022)
  b.box(active ? 0x17555b : 0x253540, [-.67, 1.27, 1.022], [.88, .56, .02])
  for (const s of [-1, 1]) b.oval(sage, [-.67 + s * .05, 1.32, 1.17], [.046, .098, .02], -s * .68)
  if (active) {
    for (let i = 0; i < 4; i++) b.box(i % 2 ? 0x85ecc2 : 0xffd17b, [-.54, 1.42 - i * .09, 1.008], [.26 + i % 2 * .22, .037, .012])
  }
  b.box(metal, [-.04, .839, .699], [.73, .06, .272], .022)
  b.box(paper, [-.04, .872, .619], [.34, .011, .05])
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 8; j++) b.box(paper, [-.32 + j * .08, .872, .699 + i * .079], [.059, .011, .052])
  }
  b.oval(paper, [.49, .85, .697], [.081, .056, .127])
  b.box(0x6388a5, [.55, .837, 1.086], [.36, .058, .41], .02, [0, -.22, 0])
  b.box(porcelain, [.58, .867, 1.18], [.16, .008, .055], 0, [0, -.22, 0])
  b.cylinder(porcelain, [.955, .908, .89], .108, .198, .102)
  b.cylinder(0x754934, [.955, 1.01, .89], .084, .009)
  b.shade(.92, .813, .86, .25, .21, .39)
  b.shade(-.72, .813, 1.04, .52, .34, .41)
  b.shade(.53, .813, 1.07, .34, .34, .27)
  b.shade(-.06, .813, .69, .61, .23, .31)
  b.finish(desk)
  return desk
}
