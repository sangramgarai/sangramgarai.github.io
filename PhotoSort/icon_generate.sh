# Option A: Using ImageMagick
magick icons/icon.svg -resize 192x192 icons/icon-192.png
magick icons/icon.svg -resize 512x512 icons/icon-512.png

# Option B: Using Inkscape
inkscape icons/icon.svg -w 192 -h 192 -o icons/icon-192.png
inkscape icons/icon.svg -w 512 -h 512 -o icons/icon-512.png