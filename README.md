# MapTap League

Our group chat's [MapTap](https://maptap.gg) dashboard: weekly standings, who's best where, every round on a map.

Static site: `index.html` + `app.js` read `data.json`, which a scheduled job regenerates from the
group chat and pushes here. Round locations come from each day's MapTap puzzle; country/region
boundaries from [Natural Earth](https://www.naturalearthdata.com) (public domain).
