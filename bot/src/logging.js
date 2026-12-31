// Discord errors carry the request's address and body. For character messages
// those hold a webhook token and private chat text, so errors are logged through
// this, which keeps only what is needed to find the problem.
function describeError(error, depth = 0) {
  if (!(error instanceof Error)) return { message: String(error) };
  const details = { name: error.name, message: error.message };
  if (error.code !== undefined) details.code = error.code;
  if (error.status !== undefined) details.status = error.status;
  if (error.stack) {
    details.stack = error.stack.split("\n").filter((line) => /^\s+at /.test(line))
      .slice(0, 8).map((line) => line.trim());
  }
  if (error.cause && depth < 2) details.cause = describeError(error.cause, depth + 1);
  return details;
}

function logError(message, error) {
  console.error(message, describeError(error));
}

module.exports = { describeError, logError };
