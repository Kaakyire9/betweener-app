import React from 'react';
import { expect, jest, test } from '@jest/globals';
import { render } from '@testing-library/react-native';
import ConnectLayout from '../app/connect/_layout';
import { useConnectProduct } from '../features/connect/components/ConnectProductProvider';

jest.mock('expo-router', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    Redirect: ({ href }: { href: string }) => React.createElement(Text, null, `redirect:${href}`),
    Stack: () => React.createElement(Text, null, 'connect routes'),
  };
});
jest.mock('../features/connect/components/ConnectProductProvider', () => ({ useConnectProduct: jest.fn() }));

const mockUseConnectProduct = jest.mocked(useConnectProduct);

test('disabled Connect redirects direct links without mounting its routes', async () => {
  mockUseConnectProduct.mockReturnValue({ ui: false, status: 'disabled', product: null });
  const screen = await render(<ConnectLayout />);
  expect(screen.getByText('redirect:/(tabs)/chat')).toBeTruthy();
  expect(screen.queryByText('connect routes')).toBeNull();
});

test('enabled staging can still mount Connect routes', async () => {
  mockUseConnectProduct.mockReturnValue({ ui: true, status: 'disabled', product: null });
  const screen = await render(<ConnectLayout />);
  expect(screen.getByText('connect routes')).toBeTruthy();
});
