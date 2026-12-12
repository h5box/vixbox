// 本地服务的错误：跟 imagine 服务端同一套状态码，界面按 {"error": "…"} 直接拿来当提示。

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** 请求本身不对（不认识的值、缺输入）：400 */
export class RequestError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

export class NotFound extends HttpError {
  constructor(message: string) {
    super(404, message);
  }
}

/** 状态不允许（还在跑不能删、已经结束不能取消）：409 */
export class Conflict extends HttpError {
  constructor(message: string) {
    super(409, message);
  }
}

/** 认识但这台用不了（权重没下、引擎没起来）：503 */
export class EngineError extends HttpError {
  constructor(message: string) {
    super(503, message);
  }
}
