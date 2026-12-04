const { start } = require("./server");

start().catch((error) => {
  console.error("Unable to start Ali Boxing Club under Passenger:", error);
  process.exitCode = 1;
});
