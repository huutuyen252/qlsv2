import { SinhVien, MonHoc, Diem, RenLuyen, ThoiKhoaBieu, ThiLaiHocLai, NamHoc, HocKy, Lop } from '../types';
export const INITIAL_NAM_HOC: NamHoc[] = [];
export const INITIAL_HOC_KY: HocKy[] = [];
export const INITIAL_LOP: Lop[] = [];

export const INITIAL_SINH_VIEN: SinhVien[] = [
  {
    maSV: 'SV001',
    hoTen: 'Nguyễn Văn An',
    ngaySinh: '2005-03-15',
    gioiTinh: 'Nam',
    lop: 'ĐH Kỹ thuật cơ sở 1',
    khoa: 'Khoa Kỹ thuật cơ sở',
    soDienThoai: '0912345671',
    email: 'sv001@tdnu.edu.vn',
    diaChi: 'TP. Hồ Chí Minh',
    ngayNhapHoc: '2025-09-05',
    trangThai: 'Đang học',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
  },
  {
    maSV: 'SV002',
    hoTen: 'Trần Thị Bình',
    ngaySinh: '2005-07-22',
    gioiTinh: 'Nữ',
    lop: 'ĐH Kỹ thuật cơ sở 1',
    khoa: 'Khoa Kỹ thuật cơ sở',
    soDienThoai: '0912345672',
    email: 'sv002@tdnu.edu.vn',
    diaChi: 'Đồng Nai',
    ngayNhapHoc: '2025-09-05',
    trangThai: 'Đang học',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150',
  },
  {
    maSV: 'SV003',
    hoTen: 'Lê Hoàng Cường',
    ngaySinh: '2005-11-09',
    gioiTinh: 'Nam',
    lop: 'ĐH Kỹ thuật cơ sở 1',
    khoa: 'Khoa Kỹ thuật cơ sở',
    soDienThoai: '0912345673',
    email: 'sv003@tdnu.edu.vn',
    diaChi: 'Bình Dương',
    ngayNhapHoc: '2025-09-05',
    trangThai: 'Đang học',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150',
  },
  {
    maSV: 'SV004',
    hoTen: 'Phạm Minh Đức',
    ngaySinh: '2005-01-30',
    gioiTinh: 'Nam',
    lop: 'ĐH Kỹ thuật cơ sở 1',
    khoa: 'Khoa Kỹ thuật cơ sở',
    soDienThoai: '0912345674',
    email: 'sv004@tdnu.edu.vn',
    diaChi: 'Long An',
    ngayNhapHoc: '2025-09-05',
    trangThai: 'Đang học',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150',
  },
  {
    maSV: 'SV005',
    hoTen: 'Vũ Thu Giang',
    ngaySinh: '2005-09-18',
    gioiTinh: 'Nữ',
    lop: 'ĐH Kỹ thuật cơ sở 1',
    khoa: 'Khoa Kỹ thuật cơ sở',
    soDienThoai: '0912345675',
    email: 'sv005@tdnu.edu.vn',
    diaChi: 'Bà Rịa - Vũng Tàu',
    ngayNhapHoc: '2025-09-05',
    trangThai: 'Đang học',
    avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150',
  },
];

export const INITIAL_MON_HOC: MonHoc[] = [];
export const INITIAL_DIEM: Diem[] = [];
export const INITIAL_REN_LUYEN: RenLuyen[] = [];
export const INITIAL_THOI_KHOA_BIEU: ThoiKhoaBieu[] = [];
export const INITIAL_THI_LAI_HOC_LAI: ThiLaiHocLai[] = [];
