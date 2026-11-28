interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 34, className = '' }: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Forensic Shield Outline */}
      <path
        d="M20 3L6 8.8V18.8C6 27.6 11.9 35.4 20 37.8C28.1 35.4 34 27.6 34 18.8V8.8L20 3Z"
        fill="#0F172A"
        stroke="#06B6D4"
        strokeWidth="1.75"
      />
      {/* Digital Fingerprint Concentric Arcs inside Lens */}
      <circle cx="18.5" cy="18.5" r="7.5" stroke="#3B82F6" strokeWidth="1.6" />
      <path
        d="M14.5 18.5C14.5 16.3 16.3 14.5 18.5 14.5C20.7 14.5 22.5 16.3 22.5 18.5"
        stroke="#06B6D4"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M16.5 19.2C16.5 17.8 17.4 16.8 18.5 16.8C19.6 16.8 20.5 17.8 20.5 19.2C20.5 20.8 19.7 22 18.5 22.4"
        stroke="#38BDF8"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      {/* Magnifying Glass Handle */}
      <path
        d="M24 24L29.5 29.5"
        stroke="#06B6D4"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
