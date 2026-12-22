// 文档兼容 defineTool：接受标准 JSON Schema（非 spec DSL），直接产出 ToolDefinition。
// 依据（安装包内 @deepseek-ai/dsh-tools）：
//   ctx.tools.register(tool) 要求 tool.parameters 与 tool.output.schema 都是「已编译的
//   标准 JSON Schema 子集」；output.render 是 (args, value) => ContentBlock[] 的纯函数；
//   execute 是 async (args, exec) => value，返回 output.schema 声明的规范值。
// 真正的 defineTool 会把 spec DSL 用 parameterSchemaSpecToJsonSchema 转换；本实现
// 直接接收标准 JSON Schema，因此不依赖该转换，也不依赖 @deepseek-ai/dsh-tools 包。
//
// 支持的关键字子集（与 JsonSchemaNode 一致）：type / oneOf / properties / required /
// additionalProperties / items / enum / const / description / title / default。
// 不接受 minLength / pattern / format 等超出子集的关键字（运行时 assertSupportedJsonSchema 会拒绝）。

/** 生成「把规范 JSON 值投影为文本内容块」的默认 render。 */
export function textContent(value) {
  return [{ type: 'text', text: JSON.stringify(value) }];
}

/**
 * @param {object} options
 * @param {string} options.name
 * @param {string} options.description
 * @param {object} options.parameters  对象型标准 JSON Schema
 * @param {{ schema: object, render: Function }} options.output
 * @param {Function} options.execute  async (args, exec) => value
 * @param {string} [options.host]
 */
export function defineTool({ name, description, parameters, output, execute, host }) {
  if (typeof name !== 'string' || name.length === 0) throw new TypeError('defineTool: name 必填');
  if (typeof description !== 'string') throw new TypeError(`defineTool(${name}): description 必填`);
  if (!parameters || typeof parameters !== 'object' || parameters.type !== 'object'
    || !parameters.properties || typeof parameters.properties !== 'object') {
    throw new TypeError(`defineTool(${name}): parameters 必须是对象型 JSON Schema（含 type:'object' 与 properties）`);
  }
  if (!output || typeof output !== 'object' || !output.schema || typeof output.schema !== 'object'
    || typeof output.render !== 'function') {
    throw new TypeError(`defineTool(${name}): output 必须含 schema 与 render 函数`);
  }
  if (typeof execute !== 'function') throw new TypeError(`defineTool(${name}): execute 必填`);

  const tool = {
    name,
    description,
    parameters,
    output: { schema: output.schema, render: output.render },
    execute,
  };
  if (host !== undefined) tool.host = host;
  return tool;
}
