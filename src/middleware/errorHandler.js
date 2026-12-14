const logger = require('../utils/logger');

// Il parser JSON puo includere frammenti del corpo nel messaggio di errore.
// Limitiamo sia la risposta sia il log ai dati della richiesta HTTP.
const parserErrors = new Map([
  ['entity.parse.failed', [400, 'Invalid JSON body']],
  ['entity.too.large', [413, 'Request body too large']],
  ['encoding.unsupported', [415, 'Unsupported content encoding']],
  ['charset.unsupported', [415, 'Unsupported charset']],
  ['request.size.invalid', [400, 'Invalid request size']],
]);

const errorHandler = (err, req, res, next) => {
  const parserError = parserErrors.get(err.type);
  if (parserError && !res.headersSent) {
    const [status, error] = parserError;
    return res.status(status).json({ error, requestId: req.id });
  }

  // Correla l'errore alla richiesta nei log, senza esporre stack al client.
  const log = req && req.log && typeof req.log.error === 'function' ? req.log : logger;
  log.error(err.message, {
    stack: err.stack,
    method: req && req.method,
    path: req && req.originalUrl,
  });

  // Se la risposta è già partita (es. errore durante lo streaming) l'unica
  // cosa corretta è delegare al default handler di Express.
  if (res.headersSent) return next(err);

  if (err.name === 'ValidationError') {
    res.status(400).json({ error: err.message });
  } else if (err.name === 'NotFoundError') {
    res.status(404).json({ error: err.message });
  } else if (err.name === 'UnauthorizedError') {
    res.status(401).json({ error: err.message });
  } else {
    // 500: messaggio generico, ma requestId per correlare con i log.
    res.status(500).json({
      error: 'An unexpected error occurred',
      requestId: req && req.id ? req.id : undefined,
    });
  }
};

module.exports = errorHandler;

/* In this code, I have created an error handling middleware for a Node.js application.
This middleware is designed to catch and handle errors that may occur during the lifecycle of an HTTP request.
1. I have imported a custom logging module called `logger` to log error messages.
2. I have defined a function `errorHandler` that accepts four parameters: `err`, `req`, `res`, and `next`.
These parameters represent the error, the request, the response, and the callback function to pass to the next middleware, respectively.
3. Inside the `errorHandler` function, I have used the `logger` module to log the error message.
4. Then, I have used a series of `if-else` statements to handle different types of errors based on their name. If the error is a `ValidationError`,
the HTTP response will have a status 400 (Bad Request) and the error message will be returned to the client. If the error is a `NotFoundError`, the HTTP response will have a status 404 (Not Found) and the error message will be returned to the client.
If the error is an `UnauthorizedError`, the HTTP response will have a status 401 (Unauthorized) and the error message will be returned to the client.
5. If the error does not fall into any of the previous categories, the HTTP response will have a status 500 (Internal Server Error) and a generic error message will be returned to the client.
6. Finally, I have exported the `errorHandler` function as a module so that it can be used in other parts of the application. */
