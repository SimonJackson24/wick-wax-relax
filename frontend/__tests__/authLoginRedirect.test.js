import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useAuth } from '../components/AuthContext';
import Login from '../pages/auth/login';

// Mock the auth context so login() resolves successfully without a network call.
jest.mock('../components/AuthContext', () => ({
  useAuth: jest.fn(),
}));

// Mock the router so we can control ?redirect and observe where the user is sent.
const mockPush = jest.fn();
let mockQuery = {};
jest.mock('next/router', () => ({
  useRouter: () => ({
    query: mockQuery,
    asPath: '/auth/login',
    push: mockPush,
  }),
}));

const renderLogin = (user = { isAdmin: false }) => {
  useAuth.mockReturnValue({
    login: jest.fn().mockResolvedValue({ success: true, user }),
  });
  render(<Login />);
  fireEvent.change(screen.getByLabelText('Email Address'), {
    target: { value: 'user@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'correct horse battery staple' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
};

// The redirect happens inside a setTimeout after a successful login.
const flushRedirect = async () => {
  await act(async () => {
    // Let the awaited login() promise and state updates settle.
    await Promise.resolve();
  });
  act(() => {
    jest.advanceTimersByTime(1000);
  });
};

describe('Auth login post-authentication redirect', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockPush.mockClear();
    mockQuery = {};
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('falls back to /account/profile when redirect is missing', async () => {
    renderLogin();
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/account/profile');
  });

  it('follows a safe relative redirect', async () => {
    mockQuery = { redirect: '/account/orders' };
    renderLogin();
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/account/orders');
  });

  it('does not redirect to a protocol-relative external URL', async () => {
    mockQuery = { redirect: '//evil.example' };
    renderLogin();
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/account/profile');
    expect(mockPush).not.toHaveBeenCalledWith('//evil.example');
  });

  it('does not redirect to an absolute external URL', async () => {
    mockQuery = { redirect: 'https://evil.example' };
    renderLogin();
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/account/profile');
    expect(mockPush).not.toHaveBeenCalledWith('https://evil.example');
  });

  it('does not redirect when redirect is an array (repeated query param)', async () => {
    mockQuery = { redirect: ['/account', '//evil.example'] };
    renderLogin();
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/account/profile');
  });

  it('keeps admins on /admin when redirect is external', async () => {
    mockQuery = { redirect: '//evil.example/admin' };
    renderLogin({ isAdmin: true });
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/admin');
    expect(mockPush).not.toHaveBeenCalledWith('//evil.example/admin');
  });

  it('still honours a safe in-app admin redirect', async () => {
    mockQuery = { redirect: '/admin/dashboard' };
    renderLogin({ isAdmin: true });
    await flushRedirect();
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');
  });
});
