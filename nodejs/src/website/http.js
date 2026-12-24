import axios from 'axios'
import {message} from 'antd';

export const http = axios.create({
  baseURL: '/website',
})

http.interceptors.response.use(function (response) {
  if (response.data?.code !== 0) {
    if (!response.config?.skipErrorToast) message.error(response.data?.message || '请求失败');
    const err = new Error(response.data?.message || '请求失败');
    err.payload = response.data;
    throw err;
  } else {
    return response.data.data;
  }
}, function (error) {
  return Promise.reject(error);
});
