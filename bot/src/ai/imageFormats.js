// Pictures come from strangers, so only the common formats are ever decoded.
// This applies to the whole process.
const sharp = require("sharp");

sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({
  operation: [
    "VipsForeignLoadJpegBuffer",
    "VipsForeignLoadPngBuffer",
    "VipsForeignLoadNsgifBuffer",
    "VipsForeignLoadWebpBuffer",
  ],
});

module.exports = { sharp };
