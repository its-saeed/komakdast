'use client';

import React from 'react';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { usePathname } from 'next/navigation';

interface MainContentProps {
  children: React.ReactNode;
}

const MainContent: React.FC<MainContentProps> = ({ children }) => {
  const { isCollapsed } = useSidebar();
  const pathname = usePathname();
  const isNewInterview = pathname === '/';

  return (
    <main 
      className={`min-w-0 flex-1 transition-all duration-300 ${
        isNewInterview ? 'ml-0' : isCollapsed ? 'ml-16' : 'ml-64'
      }`}
    >
      <div className={isNewInterview ? 'pl-0' : 'pl-8'}>
        {children}
      </div>
    </main>
  );
};

export default MainContent;
