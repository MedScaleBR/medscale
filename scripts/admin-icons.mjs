// Gera os ícones quadrados do app do admin (tela de início do iPhone) a partir
// do logo. Uso: node scripts/admin-icons.mjs
import sharp from 'sharp'

for (const size of [192, 512]) {
  const logo = await sharp('public/logo-icon.png').resize({ width: Math.round(size * 0.7), fit: 'inside' }).toBuffer()
  await sharp({ create: { width: size, height: size, channels: 4, background: '#ffffff' } })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(`public/admin-icon-${size}.png`)
}
