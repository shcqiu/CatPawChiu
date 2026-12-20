export default {
  async fetch(request, env) {
    const authHeader = request.headers.get('Authorization')
    if (!authHeader) {
      return new Response('Authentication required', {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Basic'
        },
      });
    }
    const base64Credentials = authHeader.split(' ')[1];
    const credentials = atob(base64Credentials);
    const [username, password] = credentials.split(':');
    // 凭据从环境变量读取，未配置时一律拒绝（不再硬编码弱口令 a:b，也不打印明文）
    const expectedUser = env?.ADMIN_USER || '';
    const expectedPass = env?.ADMIN_PASS || '';
    if (!expectedUser || !expectedPass || username !== expectedUser || password !== expectedPass) {
      return new Response('Invalid credentials', {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Basic'
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
};